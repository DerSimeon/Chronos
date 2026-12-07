import { afterAll, describe, expect, it } from 'vitest'

/**
 * Chunked uploads and URL downloads against a running panel (CHRONOS_SMOKE_URL, CHRONOS_SMOKE_PASSWORD).
 * The download case needs internet access (example.com). One throwaway stack, purged at the end.
 */
const URL_ = process.env.CHRONOS_SMOKE_URL
let cookie = ''
let id = ''
async function api(method: string, p: string, body?: unknown, raw?: Uint8Array | string) {
  const r = await fetch(`${URL_}/api/v1${p}`, {
    method,
    headers: { cookie, 'content-type': raw !== undefined ? 'application/octet-stream' : 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
  })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json }
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function job(r: { status: number, json: { id: string } }) {
  expect(r.status, JSON.stringify(r.json)).toBe(202)
  for (let i = 0; i < 120; i++) {
    const run = (await api('GET', `/runs/${r.json.id}`)).json
    if (run.status !== 'running') return run as { status: string, output: string }
    await sleep(500)
  }
  throw new Error('job timed out')
}
const chunk = (path: string, offset: number, last: boolean, data: string, upload = 'test-upload-1', area = 'volumes') =>
  api('PUT', `/stacks/${id}/files/chunk?path=${encodeURIComponent(path)}&area=${area}&upload=${upload}&offset=${offset}&last=${last ? 1 : 0}`, undefined, data)

describe.skipIf(!URL_)('files: chunked upload, URL download', { timeout: 120_000 }, () => {
  afterAll(async () => {
    if (id) await api('DELETE', `/stacks/${id}?purge=true`)
  })

  it('setup', async () => {
    const r = await fetch(`${URL_}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const s = await api('POST', '/stacks', { name: `files-${Date.now().toString(36)}`, compose: 'services:\n  app:\n    image: alpine:3\n' })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    id = s.json.id
  })

  it('chunked upload: pieces append, a wrong offset is 409 with the size to resume from, the last piece lands the file', async () => {
    expect((await chunk('big/world.zip', 0, false, 'aaaa')).json).toMatchObject({ bytes: 4, done: false })
    const wrong = await chunk('big/world.zip', 10, false, 'xx')
    expect(wrong.status).toBe(409)
    expect(wrong.json.data).toMatchObject({ code: 'upload_offset', size: 4 })
    expect((await chunk('big/world.zip', 4, false, 'bbbb')).json.bytes).toBe(8)
    // not there yet, and the temp file is hidden from nothing but itself
    expect((await api('GET', `/stacks/${id}/files/content?path=big/world.zip`)).status).toBe(404)
    expect((await chunk('big/world.zip', 8, true, 'cc')).json).toMatchObject({ bytes: 10, done: true })
    expect((await api('GET', `/stacks/${id}/files/content?path=big/world.zip`)).json).toBe('aaaabbbbcc')
    expect(((await api('GET', `/stacks/${id}/files?path=big`)).json as { name: string }[]).map(e => e.name)).toEqual(['world.zip'])
    // offset 0 starts over (a second upload of the same file)
    await chunk('big/world.zip', 0, false, 'zz', 'test-upload-2')
    expect((await chunk('big/world.zip', 2, true, 'y', 'test-upload-2')).json.bytes).toBe(3)
    expect((await api('GET', `/stacks/${id}/files/content?path=big/world.zip`)).json).toBe('zzy')
    // bad ids and escapes are refused
    expect((await chunk('big/x', 0, true, 'x', '../../etc')).status).toBe(400)
    expect((await chunk('../x', 0, true, 'x')).status).toBe(403)
    const audit = (await api('GET', '/audit?limit=20')).json as { action: string, detail: { chunked?: boolean } }[]
    expect(audit.some(a => a.action === 'files.write' && a.detail.chunked)).toBe(true)
  })

  it('a half-done chunked upload in the staged area is not a staged file', async () => {
    expect((await api('PUT', `/stacks/${id}/staging`, { enabled: true })).json.staging).toBe(true)
    await chunk('data/w.zip', 0, false, 'part', 'test-upload-3', 'staged')
    expect((await api('GET', `/stacks/${id}/staged`)).json.count).toBe(0)
    await chunk('data/w.zip', 4, true, '!', 'test-upload-3', 'staged')
    expect((await api('GET', `/stacks/${id}/staged`)).json.files).toEqual([{ path: 'data/w.zip', action: 'replace' }])
    await api('DELETE', `/stacks/${id}/staged`)
  })

  it('URL download: refused before the job for non-https and private literals, in the job for private names', async () => {
    expect((await api('POST', `/stacks/${id}/files/fetch`, { url: 'http://example.com/', path: 'x' })).json.statusMessage).toMatch(/Only https/)
    expect((await api('POST', `/stacks/${id}/files/fetch`, { url: 'https://169.254.169.254/latest', path: 'x' })).json.data.code).toBe('url_private')
    const local = await job(await api('POST', `/stacks/${id}/files/fetch`, { url: 'https://localhost:3000/', path: 'x' }))
    expect(local.status).toBe('failed')
    expect(local.output).toMatch(/private or reserved/)
    expect((await api('GET', `/stacks/${id}/files/content?path=x`)).status).toBe(404)
  })

  it('URL download: a public https file lands at path (query left out of the log)', async () => {
    const run = await job(await api('POST', `/stacks/${id}/files/fetch`, { url: 'https://example.com/?token=secret', path: 'dl/example.html' }))
    expect(run.status, run.output).toBe('success')
    expect(run.output).not.toContain('secret')
    expect((await api('GET', `/stacks/${id}/files/content?path=dl/example.html`)).json).toContain('Example Domain')
  })
})
