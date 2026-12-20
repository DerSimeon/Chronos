import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { Decrypter, generateIdentity, identityToRecipient } from 'age-encryption'

/**
 * One-time encrypted backup downloads through a running panel (no Docker needed: a files backup only reads volumes/):
 *   CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=... bunx vitest run test/int/backup-download.test.ts
 */
const URL_ = process.env.CHRONOS_SMOKE_URL?.replace(/\/+$/, '')
const B = `${URL_}/api/v1`
let cookie = ''

async function api(method: string, p: string, body?: unknown, raw?: string, auth?: string) {
  const headers: Record<string, string> = auth ? { authorization: `Bearer ${auth}` } : { cookie }
  headers['content-type'] = raw === undefined ? 'application/json' : 'application/octet-stream'
  const r = await fetch(B + p, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json }
}

describe.skipIf(!URL_)('encrypted one-time backup downloads', { timeout: 120_000 }, () => {
  let id = ''
  let token = { id: '', token: '' }
  let backup = { id: '', sha256: '' }
  const identity = generateIdentity()
  const link = () => api('POST', `/stacks/${id}/backups/${backup.id}/download-url`, undefined, undefined, token.token)

  it('setup: a stack with a files backup, and a backup:read token', async () => {
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const s = await api('POST', '/stacks', { name: `bdl-${Date.now().toString(36)}`, compose: 'services:\n  app:\n    image: alpine:3\n' })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    id = s.json.id
    expect((await api('PUT', `/stacks/${id}/files/content?path=world/level.dat`, undefined, 'players')).status).toBeLessThan(300)
    const run = await api('POST', `/stacks/${id}/backups`, { kind: 'files' })
    expect(run.status).toBe(202)
    for (let i = 0; i < 60 && (await api('GET', `/runs/${run.json.id}`)).json.status === 'running'; i++) await new Promise(res => setTimeout(res, 500))
    backup = (await api('GET', `/stacks/${id}/backups`)).json.items[0]
    const t = await api('POST', '/tokens', { name: `bdl-${Date.now().toString(36)}`, scopes: ['backup:read'] })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    token = t.json
  })

  it('no recipients: refused, never plaintext', async () => {
    const r = await link()
    expect(r.status).toBe(409)
    expect(r.json.data.code).toBe('no_recipients')
  })

  it('recipients are validated; a secret key is refused', async () => {
    expect((await api('PUT', `/stacks/${id}/backup-recipients`, { recipients: ['age1nope'] })).status).toBe(400)
    expect((await api('PUT', `/stacks/${id}/backup-recipients`, { recipients: [await identity] })).status).toBe(400)
    const ok = await api('PUT', `/stacks/${id}/backup-recipients`, { recipients: [await identityToRecipient(await identity)] })
    expect(ok.status).toBe(200)
    expect(ok.json.backupRecipients).toHaveLength(1)
  })

  it('a browser session gets no link (the download re-checks rights as a token)', async () => {
    expect((await api('POST', `/stacks/${id}/backups/${backup.id}/download-url`)).json.data.code).toBe('token_required')
  })

  it('round trip: the link serves age ciphertext once; the key holder gets the backup with the recorded sha256', async () => {
    const r = await link()
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json).toMatchObject({ encrypted: true, sha256Plain: backup.sha256 })
    expect(r.json.filename).toMatch(/\.tar\.gz\.age$/)

    const res = await fetch(r.json.url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe('sandbox')
    expect(res.headers.get('content-disposition')).toContain('.age')
    const cipher = new Uint8Array(await res.arrayBuffer())
    expect(cipher.length).toBe(Number(res.headers.get('content-length')))
    expect(Buffer.from(cipher.subarray(0, 21)).toString()).toBe('age-encryption.org/v1')

    const dec = new Decrypter()
    dec.addIdentity(await identity)
    const plain = await dec.decrypt(cipher)
    expect(createHash('sha256').update(plain).digest('hex')).toBe(r.json.sha256Plain)
    expect(gunzipSync(plain).includes('players')).toBe(true)

    const again = await fetch(r.json.url)
    expect(again.status).toBe(410)
    expect((await again.json()).data.code).toBe('gone')

    const audit = (await api('GET', '/audit?action=backup.download&limit=5')).json as { detail: { backupId?: string, via?: string, encrypted?: boolean } }[]
    expect(audit.find(a => a.detail.backupId === backup.id && a.detail.via === 'mcp-url' && a.detail.encrypted)).toBeTruthy()
  })

  it('folders: the panel gets a tar.gz; a token gets a one-time link, with its own scope', async () => {
    const root = async (r: Response) => {
      expect(r.status).toBe(200)
      expect(r.headers.get('content-disposition')).toContain('world.tar.gz')
      const gz = Buffer.from(await r.arrayBuffer())
      expect(gz.length).toBe(Number(r.headers.get('content-length')))
      return gunzipSync(gz).toString()
    }
    expect(await root(await fetch(`${B}/stacks/${id}/files/folder?path=world`, { headers: { cookie } }))).toContain('players')
    expect((await api('GET', `/stacks/${id}/files/folder?path=nope`)).status).toBe(404)
    expect((await api('GET', `/stacks/${id}/files/folder?path=${encodeURIComponent('../x')}`)).json.data.code).toBe('path_denied')
    expect((await api('POST', `/stacks/${id}/files/folder-url`, { path: 'world' })).json.data.code).toBe('token_required')
    // backup:read alone opens no files.
    expect((await api('POST', `/stacks/${id}/files/folder-url`, { path: 'world' }, undefined, token.token)).status).toBe(403)

    const t = (await api('POST', '/tokens', { name: `fdl-${Date.now().toString(36)}`, scopes: ['server:files:read'] })).json as { id: string, token: string }
    const link = async () => (await api('POST', `/stacks/${id}/files/folder-url`, { path: 'world' }, undefined, t.token)).json as { url: string }
    const { url } = await link()
    expect(await root(await fetch(url))).toContain('players')
    expect((await fetch(url)).status).toBe(410)
    const dead = await link()
    await api('DELETE', `/tokens/${t.id}`)
    expect((await fetch(dead.url)).status).toBe(401)
  })

  it('a link dies with its token', async () => {
    const r = await link()
    expect(r.status).toBe(200)
    await api('DELETE', `/tokens/${token.id}`)
    expect((await fetch(r.json.url)).status).toBe(401)
    expect((await fetch(`${URL_}/downloads/not-a-token`)).status).toBe(404)
  })

  it('cleanup', async () => {
    await api('DELETE', `/stacks/${id}/backups/${backup.id}`)
    expect((await api('DELETE', `/stacks/${id}?purge=true`)).status).toBeLessThan(300)
  })
})
