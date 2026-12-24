import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The cache is module state: every test imports a fresh copy. Storage answers asynchronously, like the real one.
const yaml = (slug: string) => `slug: ${slug}
name: ${slug}
kind: server
version: 1
variables:
  - { key: YEAR, label: Year, type: number, default: $year }
compose: 'services: {}'
`
const tick = () => new Promise(r => setTimeout(r, 1))
const storage = {
  getKeys: vi.fn(async () => (await tick(), ['templates:a.yaml', 'templates:b.yaml'])),
  getItemRaw: vi.fn(async (key: string) => (await tick(), yaml(key.slice('templates:'.length, -'.yaml'.length))))
}
let templates: typeof import('../../server/utils/templates')

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  vi.stubGlobal('useStorage', () => storage)
  vi.stubGlobal('createError', (e: { statusMessage: string }) => new Error(e.statusMessage))
  templates = await import('../../server/utils/templates')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('parallel calls on a cold cache all find their template', async () => {
  const first = templates.getTemplate('b')
  // Second caller arrives while the first one is still reading the files.
  await vi.waitFor(() => expect(storage.getItemRaw).toHaveBeenCalled(), { interval: 0 })
  const results = await Promise.allSettled([first, templates.getTemplate('b')])
  expect(results.map(r => r.status === 'fulfilled' ? r.value.slug : String(r.reason))).toEqual(['b', 'b'])
})

it('a failed load is not remembered', async () => {
  storage.getItemRaw.mockRejectedValueOnce(new Error('read failed'))
  await expect(templates.getTemplate('a')).rejects.toThrow('read failed')
  expect((await templates.getTemplate('a')).slug).toBe('a')
})

it('caches within a year and reloads $year when it changes, also for parallel calls', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2030, 11, 31) })
  const year = async () => (await templates.getTemplate('b')).variables[0]!.default
  expect(await year()).toBe(2030)
  expect(await year()).toBe(2030)
  expect(storage.getKeys).toHaveBeenCalledTimes(1)
  vi.setSystemTime(new Date(2031, 0, 1))
  expect(await Promise.all([year(), year()])).toEqual([2031, 2031])
})
