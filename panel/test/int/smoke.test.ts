import { describe, expect, it } from 'vitest'

/**
 * End-to-end API smoke across the slices, against a running panel (dev or the deploy compose):
 *   CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=... bun run test
 * Uses the admin login, creates a throwaway raw stack (alpine) and purges it at the end.
 */
const URL_ = process.env.CHRONOS_SMOKE_URL
const B = `${URL_}/api/v1`
const slug = `smoke-${Date.now().toString(36)}`
let cookie = ''

async function api(method: string, p: string, body?: unknown, o: { raw?: string, bearer?: string } = {}) {
  const r = await fetch(B + p, {
    method,
    headers: { ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : { cookie }), 'content-type': o.raw !== undefined ? 'application/octet-stream' : 'application/json' },
    body: o.raw ?? (body === undefined ? undefined : JSON.stringify(body))
  })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json, headers: r.headers }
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

describe.skipIf(!URL_)('smoke', { timeout: 300_000 }, () => {
  let stackId = ''

  it('auth: login, me, security headers, bad password', async () => {
    const bad = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: 'wrong-password' }) })
    expect(bad.status).toBe(401)
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const me = await api('GET', '/me')
    expect(me.status).toBe(200)
    expect(me.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await fetch(`${B}/me`)).status).toBe(401)
  })

  it('tokens: scoped token gets 403 outside its scopes, 401 after revoke', async () => {
    const t = await api('POST', '/tokens', { name: 'smoke', scopes: ['stack:read'], expiresInDays: 1 })
    expect(t.status).toBe(201)
    expect((await api('GET', '/stacks', undefined, { bearer: t.json.token })).status).toBe(200)
    expect((await api('GET', '/users', undefined, { bearer: t.json.token })).status).toBe(403)
    expect((await api('DELETE', `/tokens/${t.json.id}`)).status).toBeLessThan(300)
    expect((await api('GET', '/stacks', undefined, { bearer: t.json.token })).status).toBe(401)
  })

  it('stacks: linter refuses an escape, raw stack deploys', async () => {
    const evil = await api('POST', '/stacks', { name: `${slug}-x`, compose: 'services:\n  a:\n    image: alpine\n    privileged: true\n' })
    expect(evil.status).toBe(422)
    const compose = 'services:\n  app:\n    image: alpine:3\n    command: ["sh", "-c", "while true; do echo tick; sleep 1; done"]\n    volumes:\n      - ./volumes/data:/data\n'
    const s = await api('POST', '/stacks', { name: slug, compose })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    stackId = s.json.id
    // Limits first: a node with CHRONOS_BUDGET_* set refuses an unlimited stack.
    expect((await api('PUT', `/stacks/${stackId}/resources`, { cpus: 0.25, memoryMb: 64 })).status).toBe(200)
    expect((await job(await api('POST', `/stacks/${stackId}/up`))).status).toBe('success')
    const ps = (await api('GET', `/stacks/${stackId}/ps`)).json
    expect(ps.map((c: { state: string }) => c.state)).toEqual(['running'])
  })

  it('logs: service logs stream lines', async () => {
    await sleep(2000)
    const r = await fetch(`${B}/stacks/${stackId}/services/app/logs?tail=5&follow=false`, { headers: { cookie } })
    expect(await r.text()).toContain('tick')
  })

  it('files: write and read inside volumes/, traversal refused', async () => {
    expect((await api('PUT', `/stacks/${stackId}/files/content?path=${q('data/hello.txt')}`, undefined, { raw: 'v1' })).status).toBeLessThan(300)
    const read = await api('GET', `/stacks/${stackId}/files/content?path=${q('data/hello.txt')}`)
    expect(read.json).toBe('v1')
    expect(read.headers.get('content-type')).toBe('application/octet-stream')
    for (const p of ['../compose.yml', '/etc/passwd', 'data/../../compose.yml']) {
      expect((await api('GET', `/stacks/${stackId}/files/content?path=${q(p)}`)).status).toBeGreaterThanOrEqual(400)
    }
  })

  it('backups: files backup, break, restore', async () => {
    expect((await job(await api('POST', `/stacks/${stackId}/backups`, { kind: 'files' }))).status).toBe('success')
    const b = (await api('GET', `/stacks/${stackId}/backups`)).json.items[0]
    expect(b.status).toBe('ok')
    expect(b.sha256).toMatch(/^[0-9a-f]{64}$/)
    await api('PUT', `/stacks/${stackId}/files/content?path=${q('data/hello.txt')}`, undefined, { raw: 'broken' })
    expect((await job(await api('POST', `/stacks/${stackId}/backups/${b.id}/restore`))).status).toBe('success')
    expect((await api('GET', `/stacks/${stackId}/files/content?path=${q('data/hello.txt')}`)).json).toBe('v1')
  })

  it('schedules: restart schedule runs now and lands in the run history', async () => {
    const s = await api('POST', `/stacks/${stackId}/schedules`, { name: 'smoke', cron: '0 4 * * *', action: 'restart', enabled: false })
    expect(s.status).toBe(201)
    const run = await job(await api('POST', `/stacks/${stackId}/schedules/${s.json.id}/run`))
    expect(run.status).toBe('success')
    expect(run.scheduleId).toBe(s.json.id)
  })

  it('resources: limits apply on redeploy', async () => {
    expect((await api('PUT', `/stacks/${stackId}/resources`, { cpus: 0.5, memoryMb: 64 })).status).toBe(200)
    expect((await job(await api('POST', `/stacks/${stackId}/redeploy`))).status).toBe('success')
    const stats = (await api('GET', '/node/stats')).json
    expect(stats.allocation.cpus).toBeGreaterThanOrEqual(0.5)
    const ps = (await api('GET', `/stacks/${stackId}/ps`)).json
    expect(ps[0].state).toBe('running')
  })

  it('audit: mutations were recorded', async () => {
    const rows = (await api('GET', '/audit?limit=200')).json as { action: string, resourceId: string | null }[]
    const mine = new Set(rows.filter(r => r.resourceId === stackId).map(r => r.action))
    for (const a of ['stack.create', 'stack.up', 'backup.create', 'backup.restore', 'schedule.create', 'stack.resources']) expect(mine).toContain(a)
  })

  it('staging: paper stack starts with staging on; off works while nothing is staged', async () => {
    const c = await api('POST', '/stacks', { name: `Smoke paper ${slug}`, template: 'paper', values: { EULA: true } })
    expect(c.status, JSON.stringify(c.json)).toBe(201)
    expect(c.json.staging).toBe(true)
    const off = await api('PUT', `/stacks/${c.json.id}/staging`, { enabled: false })
    expect(off.status, JSON.stringify(off.json)).toBe(200)
    expect(off.json.staging).toBe(false)
    expect((await api('DELETE', `/stacks/${c.json.id}?purge=true`)).status).toBeLessThan(300)
  })

  it('cleanup: purge the stack', async () => {
    expect((await api('DELETE', `/stacks/${stackId}?purge=true`)).status).toBeLessThan(300)
  })
})
