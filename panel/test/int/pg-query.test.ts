import Docker from 'dockerode'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pgExec } from '../../server/node/local/pg'
import { pgQuery } from '../../server/node/local/pg-query'
import type { PgQuery, PgQueryError } from '../../server/node/driver'
import { readableColumnsSql, readableTables } from '../../server/utils/pg-sql'

/**
 * query_database's client against a throwaway postgres:18-alpine (no published port), on Bun like the panel:
 *   CHRONOS_PG_IT=1 bun --bun vitest run test/int/pg-query.test.ts
 */
const slug = `pgq-${Date.now().toString(36)}`
const docker = new Docker()

describe.skipIf(!process.env.CHRONOS_PG_IT)('read-only queries (real container)', { timeout: 60_000 }, () => {
  let c: Docker.Container
  const admin = (sql: string) => pgExec(docker, slug, 'db', 'app', 'app', sql)
  const run = (sql: string | undefined, o: Partial<PgQuery> = {}) => pgQuery(docker, slug, 'db', { role: 'reader', database: 'app', sql, timeoutMs: 5000, maxRows: 100, maxBytes: 64 * 1024, ...o })
  const fails = async (sql: string | undefined, o: Partial<PgQuery> = {}) => {
    const e = await run(sql, o).then(r => ({ kind: 'none', message: JSON.stringify(r), sqlstate: undefined }), (e: PgQueryError) => e)
    return { kind: e.kind, sqlstate: e.sqlstate, message: e.message }
  }
  /** Processes in the container whose command line matches. */
  const processes = async (pattern: string) => {
    const exec = await c.exec({ Cmd: ['sh', '-c', `ps -o args | grep -E '${pattern}' | grep -v grep | wc -l`], AttachStdout: true })
    const s = await exec.start({ hijack: true, stdin: false })
    let out = ''
    const sink = new PassThrough().on('data', (b: Buffer) => (out += b.toString()))
    docker.modem.demuxStream(s, sink, sink)
    await new Promise(r => s.on('end', r))
    return Number(out.trim())
  }

  beforeAll(async () => {
    c = await docker.createContainer({
      Image: 'postgres:18-alpine', Env: ['POSTGRES_USER=app', 'POSTGRES_DB=app', 'POSTGRES_PASSWORD=superpw'],
      Labels: { 'com.docker.compose.project': `chr-${slug}`, 'com.docker.compose.service': 'db' }
    })
    await c.start()
    // The init run listens on the socket only; loopback answers once the final server is up.
    for (let i = 0; (await fails(undefined, { role: 'app' })).kind !== 'role'; i++) {
      if (i > 100) throw new Error('postgres did not start')
      await new Promise(r => setTimeout(r, 300))
    }
    await admin(`
      CREATE SCHEMA economy; CREATE SCHEMA hidden;
      CREATE TABLE economy.accounts(id int PRIMARY KEY, balance numeric, email text);
      INSERT INTO economy.accounts VALUES (1, 10.50, 'secret@example.com'), (2, NULL, 'other@example.com');
      CREATE TABLE economy.private(x int); CREATE TABLE hidden.t(x int);
      CREATE TABLE economy.writable(x int);
      CREATE ROLE reader LOGIN NOINHERIT CONNECTION LIMIT 3;
      ALTER ROLE reader SET default_transaction_read_only = on;
      GRANT USAGE ON SCHEMA economy TO reader; GRANT SELECT (id, balance) ON economy.accounts TO reader;
      GRANT ALL ON hidden.t TO reader;
      -- A role that could write: shows that the transaction itself is read-only, not only the grants.
      CREATE ROLE writer LOGIN; GRANT USAGE, CREATE ON SCHEMA economy TO writer; GRANT ALL ON economy.writable TO writer;
      CREATE ROLE r_super LOGIN SUPERUSER; CREATE ROLE r_createrole LOGIN CREATEROLE; CREATE ROLE r_createdb LOGIN CREATEDB;
      CREATE ROLE r_repl LOGIN REPLICATION; CREATE ROLE r_bypass LOGIN BYPASSRLS;
      CREATE ROLE r_member LOGIN NOINHERIT; GRANT writer TO r_member WITH INHERIT FALSE;
      CREATE ROLE r_nologin;
    `)
  }, 60_000)
  afterAll(async () => {
    await c?.remove({ force: true, v: true }).catch(() => {})
  })

  it('reads allowed columns, as the role itself', async () => {
    expect(await run('SELECT id, balance FROM economy.accounts ORDER BY id')).toEqual({ columns: ['id', 'balance'], rows: [['1', '10.50'], ['2', null]], truncated: null })
    expect((await run('SELECT session_user, current_user')).rows).toEqual([['reader', 'reader']])
  })
  it('lists exactly the readable columns', async () => {
    expect(readableTables((await run(readableColumnsSql)).rows)).toEqual([{ schema: 'economy', name: 'accounts', kind: 'table', columns: [{ name: 'id', type: 'integer' }, { name: 'balance', type: 'numeric' }] }])
  })

  it.each([
    ['forbidden column', 'SELECT email FROM economy.accounts'],
    ['all columns', 'SELECT * FROM economy.accounts'],
    ['forbidden table', 'SELECT * FROM economy.private'],
    ['forbidden schema', 'SELECT * FROM hidden.t'],
    ['password hashes', 'SELECT * FROM pg_authid'],
    ['server files', 'SELECT pg_read_file(\'/etc/passwd\')'],
    ['SET ROLE to the superuser', 'SET ROLE app'],
    ['SET SESSION AUTHORIZATION', 'SET SESSION AUTHORIZATION app'],
    ['COPY to a program', 'COPY (SELECT 1) TO PROGRAM \'id\'']
  ])('%s: permission denied', async (_, sql) => expect(await fails(sql)).toMatchObject({ kind: 'postgres', sqlstate: '42501' }))

  it.each([
    ['INSERT', 'INSERT INTO economy.writable VALUES (1)'],
    ['UPDATE', 'UPDATE economy.writable SET x = 2'],
    ['DELETE', 'DELETE FROM economy.writable'],
    ['CREATE', 'CREATE TABLE economy.new(x int)'],
    ['writable CTE', 'WITH w AS (INSERT INTO economy.writable VALUES (1) RETURNING x) SELECT * FROM w'],
    ['EXPLAIN ANALYZE', 'EXPLAIN ANALYZE INSERT INTO economy.writable VALUES (1)'],
    ['switched off first, in one DO block', 'DO $$ BEGIN SET default_transaction_read_only = off; INSERT INTO economy.writable VALUES (1); END $$'],
    ['transaction made writable', 'DO $$ BEGIN SET transaction_read_only = off; INSERT INTO economy.writable VALUES (1); END $$'],
    ['DO block that commits', 'DO $$ BEGIN COMMIT; INSERT INTO economy.writable VALUES (1); END $$']
  ])('%s is refused, even for a role with write grants', async (_, sql) => {
    for (const role of ['reader', 'writer']) expect((await fails(sql, { role })).kind, role).toBe('postgres')
    expect(await admin('SELECT count(*) FROM economy.writable')).toBe('0')
  })
  it('switching read-only off in one call does not reach the next', async () => {
    for (const sql of ['SET default_transaction_read_only = off', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', 'COMMIT', 'ROLLBACK']) {
      await run(sql, { role: 'writer' })
      expect(await fails('INSERT INTO economy.writable VALUES (1)', { role: 'writer' })).toMatchObject({ sqlstate: '25006' })
    }
    expect(await fails('SET TRANSACTION READ WRITE', { role: 'writer' })).toMatchObject({ kind: 'postgres' })
  })
  it('RESET ROLE changes nothing', async () => {
    await run('RESET ROLE')
    expect(await fails('DO $$ BEGIN RESET ROLE; PERFORM email FROM economy.accounts; END $$')).toMatchObject({ sqlstate: '42501' })
  })

  it('two statements are refused, neither runs', async () => {
    expect(await fails('SELECT 1; SELECT 2')).toMatchObject({ kind: 'postgres', sqlstate: '42601' })
    expect(await fails('COMMIT; INSERT INTO economy.writable VALUES (1)', { role: 'writer' })).toMatchObject({ sqlstate: '42601' })
  })
  it('psql backslash commands are plain syntax errors', async () => {
    for (const sql of ['\\! touch /tmp/pwned', '\\copy economy.accounts to /tmp/pwned', 'SELECT 1 \\g |touch /tmp/pwned']) expect(await fails(sql)).toMatchObject({ sqlstate: '42601' })
    await expect(c.getArchive({ path: '/tmp/pwned' })).rejects.toMatchObject({ statusCode: 404 })
  })
  it('COPY to the client is refused', async () => expect((await fails('COPY (SELECT 1) TO STDOUT')).message).toMatch(/COPY is not supported/))

  it('statement timeout, also when the statement switches it off', async () => {
    for (const sql of ['SELECT pg_sleep(20)', 'SELECT set_config(\'statement_timeout\', \'0\', false), pg_sleep(20)', 'DO $$ BEGIN SET statement_timeout = 0; PERFORM pg_sleep(20); END $$']) {
      const t = Date.now()
      expect(await fails(sql, { timeoutMs: 700 }), sql).toMatchObject({ sqlstate: '57014' })
      expect(Date.now() - t).toBeLessThan(5000)
    }
  })
  it('row limit: cut off only when there are more', async () => {
    expect(await run('SELECT generate_series(1, 3)', { maxRows: 3 })).toMatchObject({ rows: [['1'], ['2'], ['3']], truncated: null })
    expect(await run('SELECT generate_series(1, 4)', { maxRows: 3 })).toMatchObject({ rows: [['1'], ['2'], ['3']], truncated: 'rows' })
    // The server stops too: all of it would take far longer than the timeout.
    expect(await run('SELECT generate_series(1, 1000000000000)', { maxRows: 5 })).toMatchObject({ truncated: 'rows' })
  })
  it('size limit: many rows, and one huge value that is never buffered whole', async () => {
    const many = await run('SELECT repeat(\'x\', 1000) FROM generate_series(1, 500)', { maxRows: 500 })
    expect(many.truncated).toBe('size')
    expect(Buffer.byteLength(JSON.stringify(many.rows))).toBeLessThanOrEqual(64 * 1024 + 1)
    const before = process.memoryUsage().rss
    expect(await run('SELECT repeat(\'x\', 200000000)')).toEqual({ columns: ['repeat'], rows: [], truncated: 'size' })
    expect(process.memoryUsage().rss - before).toBeLessThan(100_000_000)
  })
  it('a notice flood ends too', async () => expect((await fails('DO $$ BEGIN FOR i IN 1..100000 LOOP RAISE NOTICE \'%\', repeat(\'x\', 1000); END LOOP; END $$')).kind).not.toBe('timeout'))

  it.each([
    ['r_super', /superuser/], ['app', /superuser/], ['r_createrole', /CREATEROLE/], ['r_createdb', /CREATEDB/], ['r_repl', /REPLICATION/], ['r_bypass', /BYPASSRLS/], ['r_member', /member of another role/]
  ])('role %s is refused before any SQL runs', async (role, why) => {
    const e = await fails('SELECT 1', { role })
    expect(e.kind).toBe('role')
    expect(e.message).toMatch(why)
    expect((await fails(undefined, { role })).kind).toBe('role')
  })
  it('unknown role, NOLOGIN role, unknown database: an error, not a hang', async () => {
    expect((await fails('SELECT 1', { role: 'nobody' })).message).toMatch(/does not exist/)
    expect((await fails('SELECT 1', { role: 'r_nologin' })).message).toMatch(/not permitted to log in/)
    expect((await fails('SELECT 1', { database: 'nope' })).message).toMatch(/does not exist/)
  })
  it('a password rule on loopback is reported, nothing is sent', async () => {
    const execHba = async (cmd: string) => {
      const s = await (await c.exec({ Cmd: ['sh', '-c', cmd], AttachStdout: true, User: 'postgres' })).start({ hijack: true, stdin: false })
      await new Promise(r => s.on('end', r).resume())
    }
    await execHba('cp $PGDATA/pg_hba.conf /tmp/hba && sed -i "1i host all reader 127.0.0.1/32 scram-sha-256" $PGDATA/pg_hba.conf')
    await admin('SELECT pg_reload_conf()')
    await new Promise(r => setTimeout(r, 500))
    expect((await fails('SELECT 1')).kind).toBe('auth')
    await execHba('cat /tmp/hba > $PGDATA/pg_hba.conf')
    await admin('SELECT pg_reload_conf()')
    await new Promise(r => setTimeout(r, 500))
  })

  it('leaves no connection or relay process behind', async () => {
    for (let i = 0; i < 5; i++) await run('SELECT 1')
    await new Promise(r => setTimeout(r, 1500))
    expect(await admin('SELECT count(*) FROM pg_stat_activity WHERE application_name = \'chronos-query\'')).toBe('0')
    expect(await processes('^nc')).toBe(0)
  })
  it('never disturbs the server: Postgres did not see a stray child or restart its backends', async () => {
    const log = (await c.logs({ stdout: true, stderr: true })).toString()
    expect(log).toContain('database system is ready to accept connections')
    expect(log).not.toMatch(/untracked child|terminating any other active server processes|was interrupted/)
  })
})
