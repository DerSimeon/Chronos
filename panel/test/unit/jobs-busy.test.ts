import { expect, it, vi } from 'vitest'

vi.stubGlobal('createError', (o: { statusCode: number }) => Object.assign(new Error('busy'), o))
vi.stubGlobal('audit', async () => {})
vi.stubGlobal('usePrisma', () => ({ jobRun: { create: async () => ({ id: 'r' }), update: async () => ({}) } }))
const { isBusy, runJob } = await import('../../server/utils/jobs')

it('isBusy is true while runJob holds the stack, false after', async () => {
  let release!: () => void
  const held = new Promise<void>((r) => {
    release = r
  })
  expect(isBusy('s1')).toBe(false)
  await runJob({ stackId: 's1', action: 'x', actor: { type: 'user' } }, async () => {
    await held
    return 0
  })
  expect(isBusy('s1')).toBe(true)
  expect(isBusy('s2')).toBe(false)
  release()
  await vi.waitFor(() => expect(isBusy('s1')).toBe(false))
})
