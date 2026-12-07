import { Client, type SFTPWrapper } from 'ssh2'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * SFTP against a running panel with CHRONOS_SFTP_BIND (CHRONOS_SMOKE_URL, CHRONOS_SMOKE_PASSWORD, CHRONOS_SMOKE_SFTP=host:port).
 * One throwaway raw stack with staging on, purged at the end.
 */
const URL_ = process.env.CHRONOS_SMOKE_URL
const SFTP = process.env.CHRONOS_SMOKE_SFTP
const user = process.env.CHRONOS_SMOKE_USER ?? 'admin'
const password = process.env.CHRONOS_SMOKE_PASSWORD ?? ''
let cookie = ''
const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`${URL_}/api/v1${p}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: await r.json().catch(() => null) }
}
const p = <T>(fn: (cb: (e: Error | null | undefined, r?: T) => void) => void) => new Promise<T>((res, rej) => fn((e, r) => (e ? rej(e) : res(r as T))))

describe.skipIf(!URL_ || !SFTP)('sftp', { timeout: 60_000 }, () => {
  let id = ''
  let conn: Client
  let sftp: SFTPWrapper

  afterAll(async () => {
    conn?.end()
    if (id) await api('DELETE', `/stacks/${id}?purge=true`)
  })

  it('setup: a stack with staging on, then log in', async () => {
    const r = await fetch(`${URL_}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const s = await api('POST', '/stacks', { name: `sftp-${Date.now().toString(36)}`, compose: 'services:\n  app:\n    image: alpine:3\n' })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    id = s.json.id
    expect((await api('PUT', `/stacks/${id}/staging`, { enabled: true })).json.staging).toBe(true)
    const [host, port] = SFTP!.split(':')
    conn = new Client()
    await new Promise<void>((res, rej) => conn.on('ready', () => res()).on('error', rej).connect({ host, port: Number(port), username: `${user}.${s.json.slug}`, password }))
    sftp = await p<SFTPWrapper>(cb => conn.sftp(cb))
  })

  it('the top folder can be stat-ed, also as data/.. (clients stat before cd)', async () => {
    await p(cb => sftp.mkdir('/data', cb))
    for (const path of ['/', '/data/..', '.']) expect((await p<{ isDirectory: () => boolean }>(cb => sftp.stat(path, cb))).isDirectory()).toBe(true)
  })

  it('/.staged is listed at the top while empty, takes uploads, and keeps areas apart', async () => {
    expect((await p<{ filename: string }[]>(cb => sftp.readdir('/', cb))).map(e => e.filename).sort()).toEqual(['.staged', 'data'])
    expect(await p<unknown[]>(cb => sftp.readdir('/.staged', cb))).toEqual([])
    await p(cb => sftp.mkdir('/.staged/data', cb))
    await new Promise<void>((res, rej) => sftp.createWriteStream('/.staged/data/a.jar').on('close', () => res()).on('error', rej).end('jar'))
    expect((await api('GET', `/stacks/${id}/staged`)).json).toMatchObject({ count: 1, files: [{ path: 'data/a.jar', action: 'replace' }] })
    await expect(p(cb => sftp.rename('/.staged/data/a.jar', '/data/a.jar', cb))).rejects.toThrow(/between live and staged/)
    await expect(p(cb => sftp.rmdir('/.staged', cb))).rejects.toThrow()
  })
})
