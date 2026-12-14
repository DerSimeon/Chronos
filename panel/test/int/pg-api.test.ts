import { PassThrough } from 'node:stream'
import Docker from 'dockerode'
import { generateIdentity, identityToRecipient } from 'age-encryption'
import { describe, expect, it } from 'vitest'

/**
 * M9 through a running panel (CHRONOS_SMOKE_URL, CHRONOS_SMOKE_PASSWORD) plus Docker on this machine (CHRONOS_PG_IT=1):
 * a postgres stack hands a login to a second postgres stack (the "app"), which then connects with $DATABASE_URL.
 *   CHRONOS_PG_IT=1 CHRONOS_SMOKE_URL=... CHRONOS_SMOKE_PASSWORD=... bun --bun vitest run test/int/pg-api.test.ts
 */
const URL_ = process.env.CHRONOS_SMOKE_URL
const B = `${URL_}/api/v1`
const tag = Date.now().toString(36)
let cookie = ''
const docker = new Docker()

async function api(method: string, p: string, body?: unknown) {
  const r = await fetch(B + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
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
  for (let i = 0; i < 180; i++) {
    const run = (await api('GET', `/runs/${r.json.id}`)).json
    if (run.status !== 'running') return run
    await sleep(1000)
  }
  throw new Error('job timed out')
}

/** sh -c in the stack's db container; waits until it runs. */
async function shIn(slug: string, script: string) {
  for (let i = 0; i < 60; i++) {
    const [info] = await docker.listContainers({ filters: { label: [`com.docker.compose.project=chr-${slug}`, 'com.docker.compose.service=db'] } })
    if (info) {
      const exec = await docker.getContainer(info.Id).exec({ Cmd: ['sh', '-c', script], AttachStdout: true, AttachStderr: true })
      const stream = await exec.start({ hijack: true, stdin: false })
      let out = ''
      const sink = new PassThrough()
      sink.on('data', (b: Buffer) => (out += b.toString()))
      docker.modem.demuxStream(stream, sink, sink)
      await new Promise(r => stream.on('end', r))
      const code = (await exec.inspect()).ExitCode
      if (code === 0) return out.trim()
      if (i > 50) return out.trim()
    }
    await sleep(1000)
  }
  throw new Error('container not ready')
}

describe.skipIf(!URL_ || !process.env.CHRONOS_PG_IT)('database logins via the API', { timeout: 400_000 }, () => {
  const ids: string[] = []
  let dbStack = { id: '', slug: '' }
  let app = { id: '', slug: '' }

  it('setup: a database stack and an app stack, both running', async () => {
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    for (const name of [`pgdb-${tag}`, `pgapp-${tag}`]) {
      const s = await api('POST', '/stacks', { template: 'postgres', name, values: { POSTGRES_USER: 'app', POSTGRES_DB: 'app' } })
      expect(s.status, JSON.stringify(s.json)).toBe(201)
      ids.push(s.json.id)
    }
    dbStack = (await api('GET', `/stacks/${ids[0]}`)).json
    app = (await api('GET', `/stacks/${ids[1]}`)).json
    expect((await job(await api('POST', `/stacks/${dbStack.id}/up`))).status).toBe('success')
    await shIn(dbStack.slug, 'pg_isready -U app -d app && psql -U app -d app -Atc "select 1"')
    const pg = await api('GET', `/stacks/${dbStack.id}/pg`)
    expect(pg.json).toMatchObject({ available: true, running: true, database: 'app', superuser: 'app', logins: [] })
  })

  it('refuses bad names', async () => {
    for (const name of ['Robert\'); DROP TABLE x;--', 'pg_x', 'postgres', 'app', 'a'.repeat(64)]) {
      const r = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name })
      expect(r.status, name).toBe(422)
    }
  })

  it('creates a schema login handed to the app stack; the app connects with it after a redeploy', async () => {
    const r = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'app1', targetStackId: app.id, passwordEnvName: 'DB_PASSWORD' })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.password).toBeUndefined()
    expect(r.json.redeploy.sort()).toEqual([dbStack.slug, app.slug].sort())
    const pg = await api('GET', `/stacks/${dbStack.id}/pg`)
    expect(pg.json.logins).toEqual([{ name: 'app1', mode: 'schema', database: 'app', targets: [expect.objectContaining({ slug: app.slug, envName: 'DATABASE_URL' })] }])
    // The URL var is hidden from the variable list.
    expect((await api('GET', `/stacks/${dbStack.id}/vars`)).json.some((v: { key: string }) => v.key.startsWith('CHRONOS_DB_'))).toBe(false)

    for (const s of [dbStack, app]) expect((await job(await api('POST', `/stacks/${s.id}/redeploy`))).status).toBe('success')
    const out = await shIn(app.slug, 'psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -Atc "create table if not exists t(x int); select current_user || \'/\' || current_schema()"')
    expect(out).toBe('app1/app1')
    expect(await shIn(app.slug, 'psql "$DATABASE_URL" -Atc "create table public.nope(x int)" 2>&1; true')).toMatch(/permission denied/)
    // The password alone (`#password` ref): connect with the URL minus its password.
    expect(await shIn(app.slug, 'PGPASSWORD="$DB_PASSWORD" psql "$(echo "$DATABASE_URL" | sed "s/:[^:@]*@/@/")" -Atc "select current_user"')).toBe('app1')
  })

  it('a settings save on the database stack keeps the hand-off', async () => {
    const s = await api('PUT', `/stacks/${dbStack.id}/values`, { POSTGRES_USER: 'app', POSTGRES_DB: 'app' })
    expect(s.status, JSON.stringify(s.json)).toBe(200)
    const pg = await api('GET', `/stacks/${dbStack.id}/pg`)
    expect(pg.json.logins[0].targets).toHaveLength(1)
    const secrets = await api('GET', `/stacks/${app.id}/secrets`)
    expect(secrets.json.shared.map((x: { key: string }) => x.key)).toContain('CHRONOS_DB_APP1_URL')
  })

  it('a database login without a target returns the password once', async () => {
    const r = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'app2', mode: 'database', password: 'pa\'ss\\w:rd@/x' })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json).toMatchObject({ name: 'app2', mode: 'database', database: 'app2', password: 'pa\'ss\\w:rd@/x' })
    expect((await api('GET', `/stacks/${dbStack.id}/pg`)).json.logins.map((l: { name: string }) => l.name)).toEqual(['app1', 'app2'])
  })

  it('delete removes the login and the app\'s secret env, keeps the data', async () => {
    const r = await api('DELETE', `/stacks/${dbStack.id}/pg/logins/app1`)
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.envRemoved).toBe(2) // DATABASE_URL and DB_PASSWORD
    expect((await api('GET', `/stacks/${app.id}/secrets`)).json.env).toEqual([])
    expect(await shIn(dbStack.slug, 'psql -U app -d app -Atc "select tableowner from pg_tables where tablename = \'t\'"')).toBe('app')
    expect((await api('DELETE', `/stacks/${dbStack.id}/pg/logins/app`)).status).toBe(409)
  })

  it('delete with dropData removes the login and its database while the app is connected', async () => {
    const r = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'app3', mode: 'database', targetStackId: app.id })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    for (const s of [dbStack, app]) expect((await job(await api('POST', `/stacks/${s.id}/redeploy`))).status).toBe('success')
    await shIn(app.slug, 'psql "$DATABASE_URL" -Atc "select 1"')
    await shIn(app.slug, '(psql "$DATABASE_URL" -c "select pg_sleep(300)" >/dev/null 2>&1 &) ; sleep 1')
    const d = await api('DELETE', `/stacks/${dbStack.id}/pg/logins/app3?dropData=1`)
    expect(d.status, JSON.stringify(d.json)).toBe(200)
    expect(d.json).toMatchObject({ name: 'app3', envRemoved: 1, dropped: 'database' })
    const pg = (await api('GET', `/stacks/${dbStack.id}/pg`)).json
    expect(pg.databases.map((x: { name: string }) => x.name)).not.toContain('app3')
    expect(pg.logins.map((x: { name: string }) => x.name)).not.toContain('app3')
  })

  it('drops leftover databases and schemas, refuses protected ones', async () => {
    await shIn(dbStack.slug, `psql -U app -d app -v ON_ERROR_STOP=1 -c 'CREATE DATABASE "Left-${tag}"' -c 'CREATE SCHEMA left_${tag}'`)
    const pg = (await api('GET', `/stacks/${dbStack.id}/pg`)).json
    const flag = (list: { name: string, droppable: boolean }[], n: string) => list.find(x => x.name === n)?.droppable
    expect(flag(pg.databases, `Left-${tag}`)).toBe(true)
    expect(flag(pg.databases, 'app')).toBe(false)
    expect(flag(pg.databases, 'app2')).toBe(false) // app2's own database: goes with the login
    expect(flag(pg.schemas, `left_${tag}`)).toBe(true)
    expect(flag(pg.schemas, 'app1')).toBe(true) // app1's login was deleted earlier, its schema stayed
    expect(flag(pg.schemas, 'public')).toBe(false)
    for (const [kind, name] of [['databases', `Left-${tag}`], ['schemas', `left_${tag}`]] as const) {
      const path = `/stacks/${dbStack.id}/pg/${kind}/${encodeURIComponent(name)}`
      expect((await api('DELETE', path)).status, `${kind} ${name}`).toBe(200)
      expect((await api('DELETE', path)).status, `${kind} ${name} again`).toBe(404)
    }
    expect((await api('DELETE', `/stacks/${dbStack.id}/pg/databases/app`)).status).toBe(409)
    expect((await api('DELETE', `/stacks/${dbStack.id}/pg/databases/app2`)).status).toBe(409)
    expect((await api('DELETE', `/stacks/${dbStack.id}/pg/schemas/public`)).status).toBe(409)
  })

  const game = `game_${tag}`
  it('takes over a superuser-owned database', async () => {
    await shIn(dbStack.slug, `psql -U app -d app -v ON_ERROR_STOP=1 -c 'CREATE DATABASE ${game}'`)
    expect((await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: game, mode: 'database' })).status).toBe(422)
    const r = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: game, mode: 'database', adopt: true, password: 'game-pass-123' })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json).toMatchObject({ name: game, mode: 'database', database: game })
    expect((await api('GET', `/stacks/${dbStack.id}/pg`)).json.logins).toContainEqual(expect.objectContaining({ name: game, mode: 'database', database: game }))
    expect(await shIn(dbStack.slug, `PGPASSWORD=game-pass-123 psql -h 127.0.0.1 -U ${game} -d ${game} -q -v ON_ERROR_STOP=1 -Atc "create table public.t(x int); select current_user"`)).toBe(game)
    // taking over the main database is refused
    expect((await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'app', mode: 'database', adopt: true })).status).toBe(422)
  })

  it('creates a schemas login in another database, handed to the app', async () => {
    const r = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'bot', mode: 'schemas', database: game, schemas: ['bridge', 'discord'], targetStackId: app.id })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json).toMatchObject({ name: 'bot', mode: 'schemas', database: game })
    expect((await api('GET', `/stacks/${dbStack.id}/pg`)).json.logins).toContainEqual(expect.objectContaining({ name: 'bot', mode: 'schemas', database: game }))
    for (const s of [dbStack, app]) expect((await job(await api('POST', `/stacks/${s.id}/redeploy`))).status).toBe('success')
    expect(await shIn(app.slug, 'psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -Atc "create table bridge.t(x int); select current_database()"')).toBe(game)
    const clash = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'bot2', mode: 'schemas', database: game, schemas: ['bridge'] })
    expect(clash.status, JSON.stringify(clash.json)).toBe(422)
    expect((await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: 'bot3', mode: 'schemas', database: 'postgres', schemas: ['x'] })).status).toBe(422)
  })

  it('refuses what would strand a schemas login, and taking over a database with tables', async () => {
    const r = await api('DELETE', `/stacks/${dbStack.id}/pg/logins/${game}?dropData=1`)
    expect(r.status, JSON.stringify(r.json)).toBe(409)
    expect((await api('GET', `/stacks/${dbStack.id}/pg`)).json.logins.map((l: { name: string }) => l.name)).toContain(game)
    await shIn(dbStack.slug, `psql -U app -d app -v ON_ERROR_STOP=1 -c 'CREATE DATABASE full_${tag}' && psql -U app -d full_${tag} -v ON_ERROR_STOP=1 -c 'create table t(x int)'`)
    const a = await api('POST', `/stacks/${dbStack.id}/pg/logins`, { name: `full_${tag}`, mode: 'database', adopt: true })
    expect(a.status, JSON.stringify(a.json)).toBe(422)
    expect((await api('GET', `/stacks/${dbStack.id}/pg`)).json.databases.find((d: { name: string }) => d.name === `full_${tag}`).owner).toBe('app')
  })

  it('deletes a schemas login with its data', async () => {
    const d = await api('DELETE', `/stacks/${dbStack.id}/pg/logins/bot?dropData=1`)
    expect(d.status, JSON.stringify(d.json)).toBe(200)
    expect(d.json).toMatchObject({ name: 'bot', dropped: 'schemas' })
    expect(await shIn(dbStack.slug, `psql -U app -d ${game} -Atc "select count(*) from pg_namespace where nspname in ('bridge', 'discord')"`)).toBe('0')
  })

  it('restores one database from a pg backup: lists the names, checks scope and kind, audits the name', async () => {
    const q = (db: string, sql: string) => shIn(dbStack.slug, `psql -U app -d ${db} -v ON_ERROR_STOP=1 -Atc "${sql}"`)
    await q('app', 'create database side')
    await q('side', 'create table s(x int); insert into s values (1)')
    await q('app', 'create table keep(x int); insert into keep values (1); create role lg login password \'one\'')
    expect((await job(await api('POST', `/stacks/${dbStack.id}/backups`, { kind: 'pg' }))).status).toBe('success')
    expect((await job(await api('POST', `/stacks/${dbStack.id}/backups`, { kind: 'files' }))).status).toBe('success')
    const items = (await api('GET', `/stacks/${dbStack.id}/backups`)).json.items as { id: string, kind: string }[]
    const pgId = items.find(b => b.kind === 'pg')!.id
    const filesId = items.find(b => b.kind === 'files')!.id

    const names = await api('GET', `/stacks/${dbStack.id}/backups/${pgId}/databases`)
    expect(names.json.databases).toEqual(expect.arrayContaining(['app', 'side']))
    expect((await api('GET', `/stacks/${dbStack.id}/backups/${filesId}/databases`)).status).toBe(400)
    const files = await api('POST', `/stacks/${dbStack.id}/backups/${filesId}/restore`, { database: 'side' })
    expect(files.status).toBe(400)
    expect(files.json.data.code).toBe('unsupported')

    // backup:read alone may not list a backup's databases (that is for restoring).
    const tok = await api('POST', '/tokens', { name: `ro-${tag}`, scopes: ['backup:read'] })
    expect(tok.status, JSON.stringify(tok.json)).toBe(201)
    const ro = await fetch(`${B}/stacks/${dbStack.id}/backups/${pgId}/databases`, { headers: { authorization: `Bearer ${tok.json.token}` } })
    expect(ro.status).toBe(403)
    // ... nor get an encrypted download link for a pg backup (it holds every database): needs database:read.
    expect((await api('PUT', `/stacks/${dbStack.id}/backup-recipients`, { recipients: [await identityToRecipient(await generateIdentity())] })).status).toBe(200)
    const link = await fetch(`${B}/stacks/${dbStack.id}/backups/${pgId}/download-url`, { method: 'POST', headers: { authorization: `Bearer ${tok.json.token}` } })
    expect(link.status).toBe(403)
    await api('DELETE', `/tokens/${tok.json.id}`)

    const missing = await job(await api('POST', `/stacks/${dbStack.id}/backups/${pgId}/restore`, { database: 'nope' }))
    expect(missing.status).toBe('failed')
    expect(missing.output).toMatch(/no database "nope" \(it has: .*side/)

    await q('side', 'insert into s values (2)')
    await q('app', 'insert into keep values (2); alter role lg password \'two\'')
    const verifier = await q('app', 'select rolpassword from pg_authid where rolname = \'lg\'')
    const one = await job(await api('POST', `/stacks/${dbStack.id}/backups/${pgId}/restore`, { database: 'side' }))
    expect(one.status, one.output).toBe('success')
    expect(one.output).toContain('restoring only side; other databases untouched')
    expect(await q('side', 'select count(*) from s')).toBe('1')
    expect(await q('app', 'select count(*) from keep')).toBe('2')
    expect(await q('app', 'select rolpassword from pg_authid where rolname = \'lg\'')).toBe(verifier)

    const audit = (await api('GET', '/audit?action=backup.restore&limit=5')).json as { detail: { backupId?: string, database?: string } }[]
    expect(audit.find(a => a.detail.backupId === pgId && a.detail.database === 'side')).toBeTruthy()
  })

  it('cleanup', async () => {
    for (const id of ids) expect((await api('DELETE', `/stacks/${id}?purge=true`)).status).toBeLessThan(300)
    const nets = (await api('GET', '/networks')).json as { name: string }[]
    for (const n of nets.filter(x => x.name.startsWith(`pg-${dbStack.id.slice(0, 8)}`))) await api('DELETE', `/networks/${n.name}`)
  })
})
