import { describe, expect, it } from 'vitest'

/**
 * Staged deploys against a running panel (CHRONOS_SMOKE_URL, CHRONOS_SMOKE_PASSWORD). Uses two throwaway stacks:
 * a raw alpine stack (no primary service) and a valkey template stack (primary service `valkey`), both purged at the end.
 * The ordering and locking rules are also covered by test/unit/staged-start.test.ts with a mocked driver.
 */
const URL_ = process.env.CHRONOS_SMOKE_URL
const B = `${URL_}/api/v1`
const tag = Date.now().toString(36)
let cookie = ''

async function api(method: string, p: string, body?: unknown, raw?: string) {
  const r = await fetch(B + p, {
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
  for (let i = 0; i < 300; i++) {
    const run = (await api('GET', `/runs/${r.json.id}`)).json
    if (run.status !== 'running') return run
    await sleep(1000)
  }
  throw new Error('job timed out')
}
const q = encodeURIComponent
const stage = (id: string, path: string, content: string) => api('PUT', `/stacks/${id}/files/content?area=staged&path=${q(path)}`, undefined, content)
const live = (id: string, path: string) => api('GET', `/stacks/${id}/files/content?path=${q(path)}`)

describe.skipIf(!URL_)('staged deploys', { timeout: 300_000 }, () => {
  let raw = ''
  let tpl = ''

  it('setup: login, a raw stack and a valkey stack, staging on', async () => {
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const compose = 'services:\n  app:\n    image: alpine:3\n    command: ["sh", "-c", "while true; do sleep 1; done"]\n    volumes:\n      - ./volumes/data:/data\n'
    const a = await api('POST', '/stacks', { name: `stg-raw-${tag}`, compose })
    expect(a.status, JSON.stringify(a.json)).toBe(201)
    raw = a.json.id
    const b = await api('POST', '/stacks', { name: `stg-tpl-${tag}`, template: 'valkey', values: {} })
    expect(b.status, JSON.stringify(b.json)).toBe(201)
    tpl = b.json.id
    for (const id of [raw, tpl]) {
      if (id === raw) expect(a.json.staging).toBe(false)
      expect((await api('PUT', `/stacks/${id}/staging`, { enabled: true })).json.staging).toBe(true)
    }
    for (const id of [raw, tpl]) expect((await job(await api('POST', `/stacks/${id}/up`))).status).toBe('success')
  })

  it('stage a file: GET /staged lists it, volumes stays untouched, discard empties it', async () => {
    expect((await stage(raw, 'data/a.txt', 'one')).status).toBeLessThan(300)
    const s = await api('GET', `/stacks/${raw}/staged`)
    expect(s.status).toBe(200)
    expect(s.json).toEqual({ count: 1, files: [{ path: 'data/a.txt', action: 'replace' }], conflicts: [] })
    expect((await live(raw, 'data/a.txt')).status).toBe(404)
    expect((await api('GET', `/stacks/${raw}/files?area=staged`)).status).toBe(200)
    expect((await api('DELETE', `/stacks/${raw}/staged`)).status).toBe(204)
    expect((await api('GET', `/stacks/${raw}/staged`)).json.count).toBe(0)
  })

  it('the volumes area refuses .staged/', async () => {
    const r = await api('PUT', `/stacks/${raw}/files/content?path=${q('.staged/x')}`, undefined, 'x')
    expect(r.status).toBe(403)
    expect(r.json.data?.code ?? r.json.code).toBe('path_denied')
  })

  it('turning staging off is refused while a file is staged, fine after discard', async () => {
    await stage(raw, 'data/b.txt', 'two')
    const refused = await api('PUT', `/stacks/${raw}/staging`, { enabled: false })
    expect(refused.status).toBe(409)
    expect(refused.json.data?.code).toBe('staged_files')
    expect((await api('DELETE', `/stacks/${raw}/staged`)).status).toBe(204)
    const off = await api('PUT', `/stacks/${raw}/staging`, { enabled: false })
    expect(off.status).toBe(200)
    expect(off.json.staging).toBe(false)
  })

  it('area=staged and GET /staged are 409 staging_disabled with staging off; discard still works', async () => {
    // raw has staging off now
    const w = await stage(raw, 'data/c.txt', 'x')
    expect(w.status).toBe(409)
    expect(w.json.data?.code).toBe('staging_disabled')
    expect((await api('GET', `/stacks/${raw}/staged`)).status).toBe(409)
    expect((await api('DELETE', `/stacks/${raw}/staged`)).status).toBe(204)
    expect((await api('PUT', `/stacks/${raw}/staging`, { enabled: true })).json.staging).toBe(true)
  })

  it('restart a non-primary service with a file staged: the file stays staged', async () => {
    // the raw stack has no primary service, so `app` is not primary
    await stage(raw, 'data/x.txt', 'x')
    expect((await api('POST', `/stacks/${raw}/services/app/restart`)).status).toBe(200)
    expect((await api('GET', `/stacks/${raw}/staged`)).json.count).toBe(1)
    expect((await live(raw, 'data/x.txt')).status).toBe(404)
  })

  it('up on a running stack: the file stays staged and the job log says it waits for the next restart', async () => {
    const run = await job(await api('POST', `/stacks/${raw}/up`))
    expect(run.status).toBe('success')
    expect(run.output).toContain('staged files wait for the next restart')
    expect((await api('GET', `/stacks/${raw}/staged`)).json.count).toBe(1)
    expect((await api('DELETE', `/stacks/${raw}/staged`)).status).toBe(204)
  })

  it('restart the primary service: the file goes live in volumes and nothing stays staged', async () => {
    await stage(tpl, 'data/x.txt', 'live')
    const r = await api('POST', `/stacks/${tpl}/services/valkey/restart`)
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    const f = await live(tpl, 'data/x.txt')
    expect(f.status).toBe(200)
    expect(f.json).toBe('live')
    expect((await api('GET', `/stacks/${tpl}/staged`)).json.count).toBe(0)
  })

  it('a job holding the stack: primary restart and any service start are 409 busy, staged stays staged', async () => {
    // Eject the template stack (primary service stays `valkey`) and give it a `gate` service its primary waits on: the gate is
    // healthy only once volumes/data/go exists, so `up` blocks on it and holds the stack's job lock until the test releases it.
    expect((await api('POST', `/stacks/${tpl}/eject`)).status).toBe(200)
    const compose = [
      'services:',
      '  gate:',
      '    image: alpine:3',
      '    command: ["sh", "-c", "while true; do sleep 1; done"]',
      '    volumes:',
      '      - ./volumes/data:/data',
      '    healthcheck:',
      '      test: ["CMD", "test", "-f", "/data/go"]',
      '      interval: 1s',
      '      retries: 600',
      '  valkey:',
      '    image: alpine:3',
      '    command: ["sh", "-c", "while true; do sleep 1; done"]',
      '    volumes:',
      '      - ./volumes/data:/data',
      '    depends_on:',
      '      gate:',
      '        condition: service_healthy',
      ''
    ].join('\n')
    const saved = await api('PATCH', `/stacks/${tpl}`, { compose })
    expect(saved.status, JSON.stringify(saved.json)).toBe(200)
    expect((await live(tpl, 'data/go')).status).toBe(404)
    const up = await api('POST', `/stacks/${tpl}/up`)
    expect(up.status, JSON.stringify(up.json)).toBe(202)
    // The lock is taken before the 202 is returned and the job cannot finish before data/go exists. Wait until the job has logged
    // `$ docker compose up`, which it does strictly after its staged check (deploy.ts: running-branch check or startWithStaged), so a file
    // staged from here on is never applied by it.
    let started = false
    for (let i = 0; i < 60 && !started; i++) {
      started = String((await api('GET', `/runs/${up.json.id}`)).json.output).includes('$ docker compose up')
      if (!started) await sleep(500)
    }
    expect(started, 'up job reached compose').toBe(true)
    expect((await stage(tpl, 'data/y.txt', 'y')).status).toBeLessThan(300)
    expect((await api('GET', `/stacks/${tpl}/staged`)).json.count).toBe(1)
    // Staged + primary: takes the withStackLock path.
    const restart = await api('POST', `/stacks/${tpl}/services/valkey/restart`)
    expect(restart.status, JSON.stringify(restart.json)).toBe(409)
    expect(restart.json.data?.code).toBe('busy')
    // Another service: the isBusy path.
    const side = await api('POST', `/stacks/${tpl}/services/gate/start`)
    expect(side.status, JSON.stringify(side.json)).toBe(409)
    expect(side.json.data?.code).toBe('busy')
    expect((await api('GET', `/stacks/${tpl}/staged`)).json.count).toBe(1)
    expect((await api('PUT', `/stacks/${tpl}/files/content?path=${q('data/go')}`, undefined, '1')).status).toBeLessThan(300)
    expect((await job(up)).status).toBe('success')
    expect((await api('GET', `/stacks/${tpl}/staged`)).json.count).toBe(1)
    await api('DELETE', `/stacks/${tpl}/staged`)
  })

  it('cleanup: purge the stacks', async () => {
    for (const id of [raw, tpl]) expect((await api('DELETE', `/stacks/${id}?purge=true`)).status).toBeLessThan(300)
  })
})
