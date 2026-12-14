import { gunzipSync } from 'node:zlib'
import { Readable } from 'node:stream'
import tarStream from 'tar-stream'
import { describe, expect, it } from 'vitest'

/**
 * Backup limits and files filters through a running panel (no Docker needed: a files backup only reads volumes/):
 *   CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=... bunx vitest run test/int/backup-policy.test.ts
 */
const URL_ = process.env.CHRONOS_SMOKE_URL?.replace(/\/+$/, '')
const B = `${URL_}/api/v1`
let cookie = ''

async function api(method: string, p: string, body?: unknown, raw?: string) {
  const r = await fetch(B + p, { method, headers: { cookie, 'content-type': raw === undefined ? 'application/json' : 'application/octet-stream' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json }
}
async function job(r: { status: number, json: { id: string } }) {
  expect(r.status, JSON.stringify(r.json)).toBe(202)
  for (let i = 0; i < 120; i++) {
    const run = (await api('GET', `/runs/${r.json.id}`)).json
    if (run.status !== 'running') return run as { status: string, output: string }
    await new Promise(res => setTimeout(res, 500))
  }
  throw new Error('job timed out')
}

/** File names (without ./) in a backup's tar.gz. */
async function entries(stackId: string, bid: string) {
  const r = await fetch(`${B}/stacks/${stackId}/backups/${bid}`, { headers: { cookie } })
  const extract = tarStream.extract()
  Readable.from([gunzipSync(Buffer.from(await r.arrayBuffer()))]).pipe(extract)
  const names: string[] = []
  for await (const e of extract) {
    if (e.header.type === 'file') names.push(e.header.name.replace(/^\.\//, ''))
    e.resume()
  }
  return names.sort()
}

describe.skipIf(!URL_)('backup limits and filters', { timeout: 120_000 }, () => {
  let id = ''
  const write = (path: string, content: string) => api('PUT', `/stacks/${id}/files/content?path=${encodeURIComponent(path)}`, undefined, content)
  const read = async (path: string) => (await fetch(`${B}/stacks/${id}/files/content?path=${encodeURIComponent(path)}`, { headers: { cookie } })).text()
  const backup = async () => {
    const run = await job(await api('POST', `/stacks/${id}/backups`, { kind: 'files' }))
    expect(run.status, run.output).toBe('success')
    return (await api('GET', `/stacks/${id}/backups`)).json.items[0] as { id: string, exclude: string[] }
  }
  const policy = (p: object) => api('PUT', `/stacks/${id}/backup-policy`, p)

  it('setup: a stack with some files', async () => {
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const s = await api('POST', '/stacks', { name: `bpol-${Date.now().toString(36)}`, compose: 'services:\n  app:\n    image: alpine:3\n' })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    id = s.json.id
    for (const [p, c] of [['world/region/r.mca', 'r1'], ['world/data/d.dat', 'd1'], ['world/level.dat', 'l1'], ['plugins/a.jar', 'a1'], ['logs/latest.log', 'log1']]) {
      expect((await write(p!, c!)).status).toBeLessThan(300)
    }
  })

  it('refuses bad filters', async () => {
    for (const paths of [['../etc'], ['/abs'], ['w*'], ['a//b']]) expect((await policy({ filter: { paths } })).status).toBe(400)
    expect((await policy({ filter: { mode: 'include', paths: [] } })).status).toBe(400)
    expect((await policy({ limits: { files: 0 } })).status).toBe(400)
  })

  it('exclude filter leaves the paths out', async () => {
    expect((await policy({ filter: { mode: 'exclude', paths: ['logs', 'world/data/'] } })).status).toBe(200)
    const b = await backup()
    expect(b.exclude).toEqual(['logs', 'world/data'])
    expect(await entries(id, b.id)).toEqual(['plugins/a.jar', 'world/level.dat', 'world/region/r.mca'])
  })

  it('include filter keeps only the paths; restore takes them back and leaves the rest as it is now', async () => {
    expect((await policy({ filter: { mode: 'include', paths: ['world/region', 'plugins/a.jar', 'gone'] } })).status).toBe(200)
    const b = await backup()
    expect(await entries(id, b.id)).toEqual(['plugins/a.jar', 'world/region/r.mca'])
    await write('world/region/r.mca', 'r2')
    await write('logs/latest.log', 'log2')
    const run = await job(await api('POST', `/stacks/${id}/backups/${b.id}/restore`))
    expect(run.status, run.output).toBe('success')
    expect(await read('world/region/r.mca')).toBe('r1')
    expect(await read('logs/latest.log')).toBe('log2')
    expect(await read('world/data/d.dat')).toBe('d1')
  })

  it('limit, delete oldest: pinned ones stay and (by default) do not count', async () => {
    await policy({})
    const items = (await api('GET', `/stacks/${id}/backups`)).json.items as { id: string }[]
    const pinned = items[items.length - 1]!.id
    await api('PATCH', `/stacks/${id}/backups/${pinned}`, { pinned: true })
    expect((await policy({ limits: { files: 1 } })).status).toBe(200)
    const newest = await backup()
    const left = (await api('GET', `/stacks/${id}/backups`)).json.items as { id: string }[]
    expect(left.map(x => x.id).sort()).toEqual([newest.id, pinned].sort())
  })

  it('limit, stop: refuses new backups (409) at the limit; counting pinned ones too', async () => {
    expect((await policy({ limits: { files: 1 }, rule: 'stop' })).status).toBe(200)
    const r = await api('POST', `/stacks/${id}/backups`, { kind: 'files' })
    expect(r.status).toBe(409)
    expect(r.json.data.code).toBe('backup_limit')
    expect((await policy({ limits: { files: 2 }, rule: 'delete_oldest', countPinned: true })).status).toBe(200)
    await backup() // pinned + 2 counted -> the oldest unpinned goes
    expect(((await api('GET', `/stacks/${id}/backups`)).json.items as unknown[]).length).toBe(2)
  })

  it('cleanup', async () => {
    const items = (await api('GET', `/stacks/${id}/backups`)).json.items as { id: string }[]
    for (const b of items) {
      await api('PATCH', `/stacks/${id}/backups/${b.id}`, { pinned: false })
      await api('DELETE', `/stacks/${id}/backups/${b.id}`)
    }
    expect((await api('DELETE', `/stacks/${id}?purge=true`)).status).toBeLessThan(300)
  })
})
