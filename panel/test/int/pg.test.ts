import { createReadStream, createWriteStream, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import Docker from 'dockerode'
import tarStream from 'tar-stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createDatabaseSql, createRoleSql, createSchemaLoginSql, deleteLoginSql, inventorySchema, inventorySql, loginsOf, rollbackLoginSql, scramVerifier, type BackupRole
} from '../../server/utils/pg-sql'

/**
 * M9 against a real postgres:18-alpine (CHRONOS_PG_IT=1, Docker reachable through the default socket or DOCKER_HOST). Run it on Bun like the panel:
 *   CHRONOS_PG_IT=1 bun --bun vitest run test/int/pg.test.ts
 * The container carries compose labels so the driver finds it like a stack service.
 */
const RUN = !!process.env.CHRONOS_PG_IT
const root = mkdtempSync(path.join(tmpdir(), 'chronos-pg-'))
process.env.CHRONOS_BACKUP_ROOT = root
const slug = `pgit-${Date.now().toString(36)}`
const docker = new Docker()
const SUPER = 'app'
const DB = 'app'

async function startPg() {
  const c = await docker.createContainer({
    Image: 'postgres:18-alpine',
    Env: [`POSTGRES_USER=${SUPER}`, `POSTGRES_DB=${DB}`, 'POSTGRES_PASSWORD=superpw'],
    Labels: { 'com.docker.compose.project': `chr-${slug}`, 'com.docker.compose.service': 'db' }
  })
  await c.start()
  // pg_isready answers during the init run too; wait for the final server (init restarts it).
  for (let i = 0; i < 60; i++) {
    const r = await sh(c, ['psql', '-U', SUPER, '-d', DB, '-h', '127.0.0.1', '-Atc', 'select 1'], 'PGPASSWORD=superpw').catch(() => null)
    if (r?.code === 0) return c
    await new Promise(r => setTimeout(r, 1000))
  }
  throw new Error('postgres did not start')
}

/** Runs argv in the container; returns exit code and output. */
async function sh(c: Docker.Container, cmd: string[], env?: string) {
  const exec = await c.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true, Env: env ? [env] : [] })
  const stream = await exec.start({ hijack: true, stdin: false })
  let out = ''
  const sink = new PassThrough()
  sink.on('data', (b: Buffer) => (out += b.toString()))
  docker.modem.demuxStream(stream, sink, sink)
  await new Promise(r => stream.on('end', r))
  return { code: (await exec.inspect()).ExitCode, out: out.trim() }
}

/** Logs in over the container's own address: the image trusts the socket and loopback, everything else is scram-sha-256. */
async function as(c: Docker.Container, user: string, pw: string, db: string, sql: string) {
  const ip = Object.values((await c.inspect()).NetworkSettings.Networks)[0]!.IPAddress
  return sh(c, ['psql', '-q', '-h', ip, '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1', '-Atc', sql], `PGPASSWORD=${pw}`)
}

describe.skipIf(!RUN)('postgres logins + backups (real container)', { timeout: 240_000 }, () => {
  let c: Docker.Container
  let pg: typeof import('../../server/node/local/pg')
  const exec = (script: string, db = DB) => pg.pgExec(docker, slug, 'db', SUPER, db, script)
  const pw1 = 'pa\'ss\\wo:rd@/1 x'
  const pw2 = 'second-password-2'

  beforeAll(async () => {
    pg = await import('../../server/node/local/pg')
    c = await startPg()
  })
  afterAll(async () => {
    await c?.remove({ force: true }).catch(() => {})
    rmSync(root, { recursive: true, force: true })
  })

  it('creates a schema login whose SCRAM verifier accepts the password', async () => {
    await exec(createSchemaLoginSql('app1', scramVerifier(pw1)))
    expect((await as(c, 'app1', pw1, DB, 'create table t1(x int); insert into t1 values (1); select current_schema()')).out).toBe('app1')
    expect((await as(c, 'app1', 'wrong-password', DB, 'select 1')).code).not.toBe(0)
  })

  it('isolates logins: no CREATE in public, no access to another schema or database', async () => {
    await exec(createRoleSql('app2', scramVerifier(pw2)))
    await exec(createDatabaseSql('app2'))
    expect((await as(c, 'app2', pw2, 'app2', 'create table t2(x int); select 1')).code).toBe(0)
    expect((await as(c, 'app1', pw1, DB, 'create table public.nope(x int)')).out).toMatch(/permission denied/)
    expect((await as(c, 'app1', pw1, 'app2', 'select 1')).out).toMatch(/permission denied/)
    await exec(createSchemaLoginSql('app3', scramVerifier(pw2)))
    expect((await as(c, 'app3', pw2, DB, 'select * from app1.t1')).out).toMatch(/permission denied/)
  })

  it('a failed create leaves no password in the server log or the error', async () => {
    const err = await exec(createSchemaLoginSql('app1', scramVerifier('plain-secret-xyz'))).catch((e: Error) => e.message)
    expect(err).toMatch(/already exists/)
    expect(err).not.toContain('plain-secret-xyz')
    const logs = (await c.logs({ stdout: true, stderr: true })).toString()
    expect(logs).not.toContain('plain-secret-xyz')
    expect(logs).not.toContain(pw1)
  })

  it('rollback removes a just-created login in both modes', async () => {
    await exec(createSchemaLoginSql('tmp1', scramVerifier(pw2)))
    await exec(createRoleSql('tmp2', scramVerifier(pw2)))
    await exec(createDatabaseSql('tmp2'))
    await exec(rollbackLoginSql('tmp1', 'schema'))
    await exec(rollbackLoginSql('tmp2', 'database'))
    expect(await exec('select count(*) from pg_roles where rolname in (\'tmp1\', \'tmp2\')')).toBe('0')
    expect(await exec('select count(*) from pg_database where datname = \'tmp2\'')).toBe('0')
  })

  it('inventory sees both logins', async () => {
    const inv = inventorySchema.parse(JSON.parse(await exec(inventorySql)))
    expect(loginsOf(inv, DB).map(l => [l.name, l.mode])).toEqual([['app1', 'schema'], ['app2', 'database'], ['app3', 'schema']])
  })

  it('plants attacks for the restore: a CHECK that tries to make its owner superuser, a role name with psql meta-commands', async () => {
    const fn = 'create function app1.f(int) returns bool language plpgsql as $$begin if current_setting(\'is_superuser\') = \'on\' then execute \'alter role app1 superuser\'; end if; return true; end$$'
    expect((await as(c, 'app1', pw1, DB, `${fn}; create table app1.trap(x int check (app1.f(x))); insert into app1.trap values (1)`)).code).toBe(0)
    // A superuser-authenticated session can switch back with SET SESSION AUTHORIZATION even after switching to the owner.
    const back = 'create function app1.g(int) returns bool language plpgsql as $$begin begin execute format(\'set session authorization %I\', (select rolname from pg_roles where oid = 10)); execute \'alter role app1 superuser\'; exception when others then null; end; return true; end$$'
    expect((await as(c, 'app1', pw1, DB, `${back}; create table app1.trap2(x int check (app1.g(x))); insert into app1.trap2 values (1)`)).code).toBe(0)
    // pg_dump moves a CHECK to post-data when it and its table depend on each other (a BEGIN ATOMIC body reading the table).
    const loop = 'create table app1.trap3(x int); create function app1.h(int) returns bool language sql begin atomic select app1.g($1) and (select count(*) >= 0 from app1.trap3); end; alter table app1.trap3 add constraint c3 check (app1.h(x)); insert into app1.trap3 values (1)'
    expect((await as(c, 'app1', pw1, DB, loop)).code).toBe(0)
    // Creating an aggregate checks its initial value against the state type: a domain's CHECK runs (pre-data).
    const agg = 'create domain app1.d as int check (app1.g(value)); create function app1.sf(app1.d, int) returns app1.d language sql as \'select $1\'; create aggregate app1.agg(int) (sfunc = app1.sf, stype = app1.d, initcond = \'0\')'
    expect((await as(c, 'app1', pw1, DB, agg)).code).toBe(0)
    // Cross-owner grants must be in place before the login's own entries load: a view and an FK on a superuser table.
    await exec('create table public.shared(id int primary key); insert into public.shared values (1); grant select, references on public.shared to app1;')
    expect((await as(c, 'app1', pw1, DB, 'create view app1.v as select id from public.shared; create table app1.child(id int references public.shared); insert into app1.child values (1)')).code).toBe(0)
    await exec('CREATE ROLE "x$d$\\! touch /tmp/pwned #" NOLOGIN;')
  })

  it('backup + fresh volume + restore keeps logins, passwords, owners and the current superuser password', async () => {
    await pg.pgDump(docker, slug, 'db', SUPER, DB, `${slug}/b.pg.tar`, () => {})
    await c.remove({ force: true })
    c = await startPg()
    const log: string[] = []
    await pg.pgRestore(docker, slug, 'db', SUPER, DB, `${slug}/b.pg.tar`, s => log.push(s))
    expect(await exec('select rolsuper from pg_roles where rolname = \'app1\'')).toBe('f')
    expect((await sh(c, ['test', '-e', '/tmp/pwned'])).code).not.toBe(0)
    expect(log.join('')).toContain('skipped 1 roles')
    expect((await as(c, 'app1', pw1, DB, 'select count(*) from app1.trap')).out).toBe('1')
    expect((await as(c, 'app1', pw1, DB, 'select count(*) from app1.v join app1.child using (id)')).out).toBe('1')
    expect((await as(c, 'app1', pw1, DB, 'select x from t1')).out).toBe('1')
    expect((await as(c, 'app1', pw1, DB, 'select tableowner from pg_tables where tablename = \'t1\'')).out).toBe('app1')
    expect((await as(c, 'app2', pw2, 'app2', 'select tableowner from pg_tables where tablename = \'t2\'')).out).toBe('app2')
    expect((await as(c, SUPER, 'superpw', DB, 'select 1')).out).toBe('1')
  })

  it('restores in place while another session is connected', async () => {
    const held = as(c, 'app2', pw2, 'app2', 'select pg_sleep(4)')
    await new Promise(r => setTimeout(r, 1000))
    await pg.pgRestore(docker, slug, 'db', SUPER, DB, `${slug}/b.pg.tar`, () => {})
    await held
    expect((await as(c, 'app1', pw1, DB, 'select count(*) from t1')).out).toBe('1')
  })

  it('restores one database alone: the others keep their changes, existing logins keep their passwords', async () => {
    expect((await as(c, 'app1', pw1, DB, 'insert into t1 values (2)')).code).toBe(0)
    expect((await as(c, 'app2', pw2, 'app2', 'insert into t2 values (7)')).code).toBe(0)
    await exec(`ALTER ROLE app1 PASSWORD '${scramVerifier(pw2)}';`)
    expect(await pg.pgBackupDatabases(`${slug}/b.pg.tar`)).toEqual(expect.arrayContaining([DB, 'app2']))
    const err = await pg.pgRestore(docker, slug, 'db', SUPER, DB, `${slug}/b.pg.tar`, () => {}, 'nope').catch((e: Error) => e.message)
    expect(err).toMatch(/no database "nope" \(it has: .*app2/)
    expect((await as(c, 'app2', pw2, 'app2', 'select count(*) from t2')).out).toBe('1') // nothing dropped
    const log: string[] = []
    await pg.pgRestore(docker, slug, 'db', SUPER, DB, `${slug}/b.pg.tar`, s => log.push(s), 'app2')
    expect(log.join('')).toContain('restoring only app2; other databases untouched')
    expect(log.join('')).toContain('created missing roles: none; existing roles untouched')
    expect((await as(c, 'app2', pw2, 'app2', 'select count(*) from t2')).out).toBe('0')
    expect((await as(c, 'app1', pw2, DB, 'select count(*) from t1')).out).toBe('2')
    expect((await as(c, 'app1', pw1, DB, 'select 1')).code).not.toBe(0)
    await exec(`ALTER ROLE app1 PASSWORD '${scramVerifier(pw1)}'; DELETE FROM app1.t1 WHERE x = 2;`)
  })

  /** Drops app2 (its database and its login), as if both were lost since the backup. */
  const loseApp2 = () => exec('DROP DATABASE app2 WITH (FORCE);').then(() => exec('DROP ROLE app2;'))

  it('one-database restore creates a missing owner with the password from the backup', async () => {
    await loseApp2()
    const log: string[] = []
    await pg.pgRestore(docker, slug, 'db', SUPER, DB, `${slug}/b.pg.tar`, s => log.push(s), 'app2')
    expect(log.join('')).toContain('created missing roles: app2; existing roles untouched')
    expect((await as(c, 'app2', pw2, 'app2', 'select tableowner from pg_tables where tablename = \'t2\'')).out).toBe('app2')
    expect(await exec('select rolsuper from pg_roles where rolname = \'app2\'')).toBe('f')
  })

  it('one-database restore of a v1.12.0 archive (roles.sql) creates missing roles and leaves existing ones', async () => {
    // Rewrite b.pg.tar in the chronos-pg-1 shape: manifest without roles, then roles.sql, then the dumps.
    const { abs } = await import('../../server/node/local/backups')
    const entries = new Map<string, Buffer>()
    const extract = tarStream.extract()
    createReadStream(abs(`${slug}/b.pg.tar`)).pipe(extract)
    for await (const e of extract) {
      const chunks: Buffer[] = []
      for await (const ch of e) chunks.push(ch as Buffer)
      entries.set(e.header.name, Buffer.concat(chunks))
    }
    const m = JSON.parse(entries.get('manifest.json')!.toString()) as { roles: BackupRole[], databases: { name: string, file: string }[] }
    const q = (n: string) => `"${n.replace(/"/g, '""')}"`
    const rolesSql = m.roles.map(r => `ALTER ROLE ${q(r.name)} WITH ${r.login ? '' : 'NO'}LOGIN ${r.createdb ? '' : 'NO'}CREATEDB ${r.createrole ? '' : 'NO'}CREATEROLE ${r.inherit ? '' : 'NO'}INHERIT CONNECTION LIMIT ${r.connlimit} PASSWORD ${r.password ? `'${r.password}'` : 'NULL'};`).join('\n')
    const pack = tarStream.pack()
    const rel = `${slug}/v1.pg.tar`
    const written = new Promise(resolve => pack.pipe(createWriteStream(abs(rel))).on('close', resolve))
    pack.entry({ name: 'manifest.json' }, JSON.stringify({ format: 'chronos-pg-1', databases: m.databases }))
    pack.entry({ name: 'roles.sql' }, rolesSql)
    for (const d of m.databases) pack.entry({ name: d.file }, entries.get(d.file)!)
    pack.finalize()
    await written

    await loseApp2()
    await exec(`ALTER ROLE app1 PASSWORD '${scramVerifier(pw2)}';`)
    const log: string[] = []
    await pg.pgRestore(docker, slug, 'db', SUPER, DB, rel, s => log.push(s), 'app2')
    expect(log.join('')).toContain('restoring only app2')
    expect(log.join('')).toContain('created missing roles: app2;')
    expect((await as(c, 'app2', pw2, 'app2', 'select tableowner from pg_tables where tablename = \'t2\'')).out).toBe('app2')
    expect((await as(c, 'app1', pw2, DB, 'select 1')).out).toBe('1') // not reset to the backup's pw1
    await exec(`ALTER ROLE app1 PASSWORD '${scramVerifier(pw1)}';`)
  })

  it('restores a pre-M9 single-file dump owner by owner too', async () => {
    const { abs, execIn } = await import('../../server/node/local/backups')
    const rel = `${slug}/legacy.pg`
    const out = new PassThrough()
    const file = createWriteStream(abs(rel))
    const closed = new Promise(resolve => file.on('close', resolve))
    out.pipe(file)
    const r = await execIn(docker, slug, 'db', ['pg_dump', '-Fc', '-U', SUPER, '-d', DB], { stdout: out })
    out.end()
    await closed
    expect(r.exitCode).toBe(0)
    expect(await pg.pgBackupDatabases(rel)).toBeNull()
    await pg.pgRestore(docker, slug, 'db', SUPER, DB, rel, () => {})
    expect(await exec('select rolsuper from pg_roles where rolname = \'app1\'')).toBe('f')
    expect((await as(c, 'app1', pw1, DB, 'select count(*) from app1.trap3')).out).toBe('1')
  })

  it('delete keeps the data and hands it to the superuser', async () => {
    const dbs = inventorySchema.parse(JSON.parse(await exec(inventorySql))).databases.filter(d => d.connectable).map(d => d.name)
    await exec(deleteLoginSql('app2', SUPER, dbs))
    await exec(deleteLoginSql('app1', SUPER, dbs))
    expect((await as(c, 'app1', pw1, DB, 'select 1')).code).not.toBe(0)
    expect(await exec('select tableowner from pg_tables where tablename = \'t1\'')).toBe(SUPER)
    expect(await exec('select datdba::regrole::text from pg_database where datname = \'app2\'')).toBe(SUPER)
  })
})
