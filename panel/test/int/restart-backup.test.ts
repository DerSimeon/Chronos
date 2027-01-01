import { gunzipSync } from 'node:zlib'
import { Readable } from 'node:stream'
import tarStream from 'tar-stream'
import { describe, expect, it } from 'vitest'

/**
 * Backups on restart against a running panel (CHRONOS_SMOKE_URL, CHRONOS_SMOKE_PASSWORD) with Docker: a valkey stack is
 * restarted and redeployed, the database of a postgres stack is dumped with it. Order and failure paths are also covered
 * by test/unit/restart-backup.test.ts with a mocked driver.
 */
const URL_ = process.env.CHRONOS_SMOKE_URL?.replace(/\/+$/, '')
const B = `${URL_}/api/v1`
const tag = Date.now().toString(36)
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
  return { status: r.status, json }
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function job(r: { status: number, json: { id: string } }) {
  expect(r.status, JSON.stringify(r.json)).toBe(202)
  for (let i = 0; i < 300; i++) {
    const run = (await api('GET', `/runs/${r.json.id}`)).json
    if (run.status !== 'running') return run as { status: string, output: string }
    await sleep(500)
  }
  throw new Error('job timed out')
}
/** Waits for the upload-and-prune jobs a restart queues. */
async function settled(id: string) {
  for (let i = 0; i < 60; i++) {
    const runs = (await api('GET', `/stacks/${id}/runs`)).json as { status: string, action: string }[]
    if (!runs.some(r => r.status === 'running') && runs[0]?.action === 'backup_finish') return
    await sleep(500)
  }
  throw new Error('no backup_finish job')
}
const file = (id: string, content: string, area = 'volumes') => api('PUT', `/stacks/${id}/files/content?area=${area}&path=data/x.txt`, undefined, { raw: content })
const live = async (id: string) => (await api('GET', `/stacks/${id}/files/content?path=data/x.txt`)).json
const running = async (id: string) => ((await api('GET', `/stacks/${id}/ps`)).json as { state: string }[]).every(c => c.state === 'running')
const backups = async (id: string) => (await api('GET', `/stacks/${id}/backups`)).json.items as { id: string, kind: string, status: string, restart: boolean }[]

async function archived(stackId: string, bid: string, name: string) {
  const r = await fetch(`${B}/stacks/${stackId}/backups/${bid}`, { headers: { cookie } })
  const extract = tarStream.extract()
  Readable.from([gunzipSync(Buffer.from(await r.arrayBuffer()))]).pipe(extract)
  let found: string | null = null
  for await (const e of extract) {
    const chunks: Buffer[] = []
    for await (const c of e) chunks.push(Buffer.from(c as Buffer))
    if (e.header.name.replace(/^\.\//, '') === name) found = Buffer.concat(chunks).toString()
  }
  return found
}

describe.skipIf(!URL_)('backup on restart', { timeout: 300_000 }, () => {
  let app = ''
  let db = ''
  const policy = (p: object, bearer?: string) => api('PUT', `/stacks/${app}/backup-policy`, p, { bearer })

  it('setup: an app stack with staging and a postgres stack, both running', async () => {
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const create = async (template: string) => {
      const s = await api('POST', '/stacks', { name: `rb-${template}-${tag}`, template, values: {} })
      expect(s.status, JSON.stringify(s.json)).toBe(201)
      return s.json.id as string
    }
    app = await create('valkey')
    db = await create('postgres')
    expect((await api('PUT', `/stacks/${app}/staging`, { enabled: true })).json.staging).toBe(true)
    for (const id of [app, db]) expect((await job(await api('POST', `/stacks/${id}/up`))).status).toBe('success')
    for (let i = 0; i < 60 && !Array.isArray((await api('GET', `/stacks/${db}/pg`)).json.databases); i++) await sleep(1000)
    expect((await file(app, 'old')).status).toBeLessThan(300)
  })

  it('the database stack must have a database and needs backup:create there', async () => {
    for (const pgStackId of [app, '00000000-0000-4000-8000-000000000000']) expect((await policy({ restart: { pgStackId } })).status).toBe(422)
    const t = await api('POST', '/tokens', { name: `rb-${tag}`, scopes: ['stack:read', 'backup:read', 'backup:create', 'backup:delete', 'server:power'], resourceIds: [app] })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    expect((await policy({ restart: { pgStackId: db } }, t.json.token)).status).toBe(403)
    expect((await policy({ restart: { pgStackId: db } })).status).toBe(200)
    // Unchanged restart settings: the limits stay editable without rights on the database stack.
    expect((await policy({ limits: { files: 9 }, restart: { pgStackId: db } }, t.json.token)).status).toBe(200)
    expect((await policy({ restart: { pgStackId: db, offsite: true } }, t.json.token)).status).toBe(403)
    await api('DELETE', `/tokens/${t.json.id}`)
  })

  it('restart: 202 with the run; backs up files and database before staged files apply', async () => {
    await file(app, 'new', 'staged')
    const r = await api('POST', `/stacks/${app}/services/valkey/restart`)
    expect(r.json.ok).toBe(true)
    const run = await job(r)
    expect(run.status, run.output).toBe('success')
    expect(run.output).toMatch(/compose stop[\s\S]*pg backup[\s\S]*archiving/)
    expect(await live(app)).toBe('new')
    expect(await running(app)).toBe(true)
    const [b] = await backups(app)
    expect(b).toMatchObject({ kind: 'files', status: 'ok', restart: true })
    expect(await archived(app, b!.id, 'data/x.txt')).toBe('old')
    expect((await backups(db))[0]).toMatchObject({ kind: 'pg', status: 'ok', restart: true })
    await settled(app)
    await settled(db)
  })

  it('redeploy backs up too; within minHours nothing is backed up', async () => {
    expect((await job(await api('POST', `/stacks/${app}/redeploy`))).status).toBe('success')
    await settled(app)
    expect(await backups(app)).toHaveLength(2)
    expect((await policy({ restart: { minHours: 24 } })).status).toBe(200)
    const run = await job(await api('POST', `/stacks/${app}/services/valkey/restart`))
    expect(run.status, run.output).toBe('success')
    expect(run.output).toContain('no restart backup')
    expect(await backups(app)).toHaveLength(2)
  })

  it('refused backup: the job fails, staged files stay staged, the stack runs with the old files', async () => {
    expect((await policy({ limits: { files: 1 }, rule: 'stop', restart: {} })).status).toBe(200)
    await file(app, 'newer', 'staged')
    for (const action of ['services/valkey/restart', 'redeploy']) {
      const run = await job(await api('POST', `/stacks/${app}/${action}`))
      expect(run.status).toBe('failed')
      expect(run.output).toContain('BACKUP FAILED')
    }
    expect(await live(app)).toBe('new')
    expect((await api('GET', `/stacks/${app}/staged`)).json.count).toBe(1)
    expect(await running(app)).toBe(true)
  })

  it('setting off: the restart answers synchronously as before', async () => {
    expect((await policy({})).status).toBe(200)
    const r = await api('POST', `/stacks/${app}/services/valkey/restart`)
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(await live(app)).toBe('newer')
  })

  it('cleanup', async () => {
    for (const id of [app, db]) expect((await api('DELETE', `/stacks/${id}?purge=true`)).status).toBeLessThan(300)
  })
})
