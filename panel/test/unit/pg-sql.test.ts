import { describe, expect, it, vi } from 'vitest'
import {
  adoptDatabaseSql, adoptIssue, connectionUrl, createDatabaseSql, createSchemasLoginSql, DB_VAR, dropOwnedSql, rollbackAdoptSql, schemasLoginsIn, schemasMarker, dropDatabaseSql, dropIssue, dropSchemaSql, ownerLoginSql, parseLegacyRoles, restorePlan, restoreRolesSql, restoreSelection, rollbackLoginSql, createRoleSql, createSchemaLoginSql, deleteLoginSql, generatePgPassword, ident,
  loginsOf, loginVar, pairNetwork, pgNameIssue, pgPasswordSchema, scramVerifier, scrubPg
} from '../../server/utils/pg-sql'
import { NETWORK_NAME } from '../../server/utils/network-rules'

vi.stubGlobal('DB_VAR', DB_VAR)
vi.stubGlobal('seal', (s: string) => `sealed:${s}`)
vi.stubGlobal('createError', (o: { statusCode: number }) => Object.assign(new Error('err'), o))
const { mergeVars, varSchema, isDbVar, customSecrets } = await import('../../server/utils/stacks')

describe('customSecrets (template stacks keep them on settings saves)', () => {
  const t = { variables: [{ key: 'DISCORD_TOKEN' }, { key: 'JAR' }] } as Parameters<typeof customSecrets>[0]
  it.each([
    ['API_KEY', true, true],
    ['DISCORD_TOKEN', true, false], // a template variable, not custom
    ['JAR', false, false],
    ['EXTRA', false, false], // not secret
    ['CHRONOS_DB_APP_URL', true, false] // database login: mergeVars keeps it
  ])('%s secret=%s -> custom %s', (key, secret, custom) => {
    expect(customSecrets(t, [{ key, value: 'v', secret }]).length).toBe(custom ? 1 : 0)
  })
})

describe('pgNameIssue', () => {
  it.each([
    ['app1', null],
    ['_x', null],
    ['a'.repeat(63), null],
    ['a'.repeat(64), 'Lowercase'],
    ['1app', 'Lowercase'],
    ['App', 'Lowercase'],
    ['a-b', 'Lowercase'],
    ['Robert\'); DROP TABLE x;--', 'Lowercase'],
    ['a"b', 'Lowercase'],
    ['', 'Lowercase'],
    ['postgres', 'Reserved'],
    ['public', 'Reserved'],
    ['template1', 'Reserved'],
    ['information_schema', 'Reserved'],
    ['pg_x', 'Reserved'],
    ['taken', 'Already exists']
  ])('%s', (name, issue) => {
    const r = pgNameIssue(name, ['taken'])
    if (issue === null) expect(r).toBeNull()
    else expect(r).toContain(issue)
  })
})

describe('passwords', () => {
  it.each([
    ['pa\'ss\\wo:rd@/x', true],
    ['short', false],
    ['line\nbreak!!', false],
    ['nul\0nul!!!', false],
    ['ümlaut-pass', false],
    ['x'.repeat(129), false]
  ])('%j accepted=%s', (pw, ok) => expect(pgPasswordSchema.safeParse(pw).success).toBe(ok))
  it('generated ones are accepted', () => expect(pgPasswordSchema.safeParse(generatePgPassword()).success).toBe(true))
})

describe('scramVerifier', () => {
  it('matches an independent computation (RFC 7677 salt, password "pencil")', () => {
    expect(scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64')))
      .toBe('SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=')
  })
  it('uses a fresh salt and never contains the password or quote characters', () => {
    const a = scramVerifier('it\'s\\secret')
    expect(a).not.toBe(scramVerifier('it\'s\\secret'))
    expect(a).not.toContain('secret')
    expect(a).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/)
  })
})

describe('script builders', () => {
  const v = 'SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2Vy'
  it('schema login: one transaction, password only as a psql variable', () => {
    expect(createSchemaLoginSql('app1', v)).toBe([
      `\\set pw '${v}'`,
      'BEGIN;',
      'CREATE ROLE "app1" LOGIN PASSWORD :\'pw\';',
      'CREATE SCHEMA "app1" AUTHORIZATION "app1";',
      'REVOKE CREATE ON SCHEMA public FROM PUBLIC;',
      'COMMIT;'
    ].join('\n'))
  })
  it('database login', () => {
    expect(createRoleSql('app2', v)).toBe(`\\set pw '${v}'\nCREATE ROLE "app2" LOGIN PASSWORD :'pw';`)
    expect(createDatabaseSql('app2')).toBe('CREATE DATABASE "app2" OWNER "app2";\nREVOKE CONNECT ON DATABASE "app2" FROM PUBLIC;')
  })
  it.each(['x\'y', 'x\\y', 'x\ny', 'x\0y'])('refuses %j as a psql variable value', (bad) => {
    expect(() => createSchemaLoginSql('app1', bad)).toThrow(/Unsafe value/)
  })
  it('delete: reassign + drop owned per connectable database, skipping names \\c cannot take', () => {
    expect(deleteLoginSql('app1', 'app', ['app', 'other db', 'app2'])).toBe([
      '\\c "app"', 'BEGIN;', 'REASSIGN OWNED BY "app1" TO "app";', 'DROP OWNED BY "app1";', 'COMMIT;',
      '\\c "app2"', 'BEGIN;', 'REASSIGN OWNED BY "app1" TO "app";', 'DROP OWNED BY "app1";', 'COMMIT;',
      'DROP ROLE "app1";'
    ].join('\n'))
  })
  it('rollback drops the new schema or database, then the role', () => {
    expect(rollbackLoginSql('app1', 'schema')).toBe('DROP SCHEMA IF EXISTS "app1" CASCADE;\nDROP ROLE IF EXISTS "app1";')
    expect(rollbackLoginSql('app2', 'database')).toBe('DROP DATABASE IF EXISTS "app2";\nDROP ROLE IF EXISTS "app2";')
  })
  it('ident doubles quotes', () => expect(ident('a"b')).toBe('"a""b"'))
})

describe('scrubPg', () => {
  it.each([
    ['ERROR:  role "x" already exists\nSTATEMENT:  CREATE ROLE x LOGIN PASSWORD \'hunter2\';', 'PASSWORD \'***\''],
    ['alter role x password \'a b c\'', 'PASSWORD \'***\'']
  ])('%j', (input, want) => {
    const out = scrubPg(input)
    expect(out).toContain(want)
    expect(out).not.toMatch(/hunter2|a b c/)
  })
})

describe('hand-off names', () => {
  it('URL percent-encodes user, password and database', () => {
    expect(connectionUrl({ user: 'app1', password: 'p@ss:w/rd\'?#', host: 'db-db', database: 'app' }))
      .toBe('postgres://app1:p%40ss%3Aw%2Frd\'%3F%23@db-db:5432/app')
  })
  it('login var is a valid, reserved variable name', () => {
    expect(loginVar('app_1')).toBe('CHRONOS_DB_APP_1_URL')
    expect(isDbVar({ key: loginVar('a') })).toBe(true)
  })
  it('pair network fits the shared network name rule', () => {
    const n = pairNetwork('0f8fad5b-d9cb-469f-a165-70867728950e', '7c9e6679-7425-40de-944b-e07fc1f90ae7')
    expect(n).toBe('pg-0f8fad5b-7c9e6679')
    expect(NETWORK_NAME.test(n)).toBe(true)
  })
})

describe('loginsOf', () => {
  it('tells database, schema and other logins apart; skips superusers and non-login roles', () => {
    const inv = {
      databases: [{ name: 'app', owner: 'app', sizeBytes: 1, connectable: true }, { name: 'b', owner: 'b', sizeBytes: 1, connectable: true }],
      roles: [
        { name: 'app', login: true, superuser: true }, { name: 'a', login: true, superuser: false },
        { name: 'b', login: true, superuser: false }, { name: 'c', login: true, superuser: false }, { name: 'g', login: false, superuser: false }
      ],
      schemas: [{ name: 'public', owner: 'pg_database_owner' }, { name: 'a', owner: 'a' }]
    }
    expect(loginsOf(inv, 'app')).toEqual([
      { name: 'a', mode: 'schema', database: 'app' },
      { name: 'b', mode: 'database', database: 'b' },
      { name: 'c', mode: 'other', database: 'app' }
    ])
  })
})

describe('drop rules', () => {
  const inv = {
    databases: [
      { name: 'haven', owner: 'haven', sizeBytes: 1, connectable: true }, { name: 'postgres', owner: 'haven', sizeBytes: 1, connectable: true },
      { name: 'app1', owner: 'app1', sizeBytes: 1, connectable: true }, { name: 'Old-Restore', owner: 'haven', sizeBytes: 1, connectable: true }
    ],
    roles: [{ name: 'haven', login: true, superuser: true }, { name: 'app1', login: true, superuser: false }, { name: 'svc', login: true, superuser: false }],
    schemas: [{ name: 'public', owner: 'pg_database_owner' }, { name: 'svc', owner: 'svc' }, { name: 'leftover', owner: 'haven' }]
  }
  it.each([
    ['database', 'haven', 'protected'], ['database', 'postgres', 'protected'], ['database', 'app1', 'protected'],
    ['database', 'Old-Restore', null], ['database', 'HAVEN', 'not_found'], ['database', 'nope', 'not_found'],
    ['schema', 'public', 'protected'], ['schema', 'svc', 'protected'], ['schema', 'leftover', null], ['schema', 'haven', 'not_found']
  ] as const)('%s %s → %s', (kind, name, code) => {
    expect(dropIssue(kind, name, inv, 'haven')?.code ?? null).toBe(code)
  })
  it('names the login that owns the data', () => expect(dropIssue('database', 'app1', inv, 'haven')?.message).toContain('app1'))
  it('drop SQL quotes names and forces database drops', () => {
    expect(dropDatabaseSql('Old-Restore')).toBe('DROP DATABASE "Old-Restore" WITH (FORCE);')
    expect(dropSchemaSql('a"b')).toBe('DROP SCHEMA "a""b" CASCADE;')
  })
})

describe('login types: take over, schemas', () => {
  const inv = {
    databases: [
      { name: 'app', owner: 'app', sizeBytes: 1, connectable: true }, { name: 'postgres', owner: 'app', sizeBytes: 1, connectable: true },
      { name: 'game', owner: 'app', sizeBytes: 1, connectable: true }, { name: 'x', owner: 'x', sizeBytes: 1, connectable: true },
      { name: 'other', owner: 'helper', sizeBytes: 1, connectable: true }
    ],
    roles: [
      { name: 'app', login: true, superuser: true, comment: null }, { name: 'x', login: true, superuser: false, comment: null },
      { name: 'helper', login: false, superuser: false, comment: null },
      { name: 'bot', login: true, superuser: false, comment: 'chronos:schemas:game' },
      { name: 'evil', login: true, superuser: false, comment: 'chronos:schemas:postgres' },
      { name: 'lost', login: true, superuser: false, comment: 'chronos:schemas:missing' },
      { name: 'hi', login: true, superuser: false, comment: 'hello' },
      { name: 'homebot', login: true, superuser: false, comment: 'chronos:schemas:app' }
    ],
    schemas: [{ name: 'public', owner: 'pg_database_owner' }, { name: 'stuff', owner: 'homebot' }]
  }
  it('loginsOf reads the schemas marker; bad or foreign comments are other', () => {
    const by = Object.fromEntries(loginsOf(inv, 'app').map(l => [l.name, l]))
    expect(by.bot).toEqual({ name: 'bot', mode: 'schemas', database: 'game' })
    expect(by.homebot).toEqual({ name: 'homebot', mode: 'schemas', database: 'app' })
    for (const n of ['evil', 'lost', 'hi']) expect(by[n]!.mode, n).toBe('other')
    expect(by.x!.mode).toBe('database')
  })
  it.each([
    ['game', null], ['app', 'main'], ['postgres', 'postgres'], ['x', 'owned'], ['other', 'owned'], ['missing', 'No database']
  ] as const)('adoptIssue %s', (name, want) => {
    const issue = adoptIssue(name, inv, 'app', 'app')
    if (want === null) expect(issue).toBeNull()
    else expect(issue).toMatch(new RegExp(want, 'i'))
  })
  it('a schema owned by a schemas login is not a leftover', () => {
    expect(dropIssue('schema', 'stuff', inv, 'app')?.code).toBe('protected')
  })
  it('a database a schemas login lives in is not a leftover', () => {
    expect(dropIssue('database', 'game', inv, 'app')).toMatchObject({ code: 'protected', message: expect.stringContaining('bot') })
  })
  it('schemasLoginsIn names the logins living in a database', () => {
    expect(schemasLoginsIn(inv, 'app', 'game')).toEqual(['bot'])
    expect(schemasLoginsIn(inv, 'app', 'x')).toEqual([])
  })
  it('schemas login: one transaction, connect grant, schemas, marker; password only as a psql variable', () => {
    const sql = createSchemasLoginSql('bot', 'SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2Vy', 'game', ['bridge', 'discord'])
    expect(sql.match(/BEGIN;/g)).toHaveLength(1)
    expect(sql.match(/COMMIT;/g)).toHaveLength(1)
    for (const l of [`CREATE ROLE "bot" LOGIN PASSWORD :'pw';`, 'GRANT CONNECT ON DATABASE "game" TO "bot";', 'CREATE SCHEMA "bridge" AUTHORIZATION "bot";', 'CREATE SCHEMA "discord" AUTHORIZATION "bot";', `COMMENT ON ROLE "bot" IS 'chronos:schemas:game';`]) expect(sql).toContain(l)
    expect(schemasMarker('game')).toBe('chronos:schemas:game')
  })
  it('take over: role, owner, connect closed; rollback gives it back', () => {
    const sql = adoptDatabaseSql('game', 'SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2Vy')
    for (const l of [`CREATE ROLE "game" LOGIN PASSWORD :'pw';`, 'ALTER DATABASE "game" OWNER TO "game";', 'REVOKE CONNECT ON DATABASE "game" FROM PUBLIC;']) expect(sql).toContain(l)
    expect(rollbackAdoptSql('game', 'app')).toBe('ALTER DATABASE "game" OWNER TO "app";\nDROP ROLE IF EXISTS "game";')
    expect(dropOwnedSql('bot')).toBe('DROP OWNED BY "bot";')
  })
})

describe('CHRONOS_DB_ vars survive variable saves', () => {
  const stored = [{ key: 'POSTGRES_USER', value: 'app', secret: false }, { key: 'CHRONOS_DB_APP1_URL', value: 'sealed:x', secret: true }]
  it('are carried over when the input leaves them out', () => {
    expect(mergeVars(stored, [{ key: 'POSTGRES_USER', value: 'app', secret: false }])).toEqual(stored)
  })
  it('cannot be set or replaced through the variables', () => {
    expect(varSchema.safeParse({ key: 'CHRONOS_DB_X_URL', value: 'postgres://evil' }).success).toBe(false)
  })
  it.each([['CHRONOS_DB_APP1_URL', true], ['CHRONOS_DB_A_B_URL', true], ['CHRONOS_DB_HOST', false], ['CHRONOS_DB_x_URL', false], ['MY_CHRONOS_DB_A_URL', false]])(
    'only CHRONOS_DB_<NAME>_URL is reserved: %s', (key, reserved) => {
      expect(DB_VAR.test(key)).toBe(reserved)
      expect(varSchema.safeParse({ key, value: 'x' }).success).toBe(!reserved)
    })
})

describe('backup roles are data, never SQL', () => {
  const v = 'SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2Vy'
  const have = (name: string, sup = false) => ({ name, super: sup, login: true, connlimit: -1 })
  const role = (name: string, password: string | null = v) => ({ name, login: true, createdb: false, createrole: false, inherit: true, connlimit: -1, password })
  it('creates missing roles, updates existing ones, passes verifiers as psql variables', () => {
    const { sql, skipped } = restoreRolesSql([role('app1'), role('app2', null)], [have('app2')])
    expect(skipped).toEqual([])
    expect(sql).toBe([
      'CREATE ROLE "app1";',
      `\\set pw0 '${v}'`,
      'ALTER ROLE "app1" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT CONNECTION LIMIT -1 PASSWORD :\'pw0\';',
      'ALTER ROLE "app2" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT CONNECTION LIMIT -1 PASSWORD NULL;'
    ].join('\n'))
  })
  it('brings back the schemas marker, and only that', () => {
    const { sql } = restoreRolesSql([{ ...role('bot'), comment: 'chronos:schemas:game' }, { ...role('x'), comment: `chronos:schemas:a'; DROP ROLE app; --` }, { ...role('y'), comment: 'hello' }], [])
    expect(sql).toContain(`\\set c0 'chronos:schemas:game'\nCOMMENT ON ROLE "bot" IS :'c0';`)
    expect(sql).not.toContain('COMMENT ON ROLE "x"')
    expect(sql).not.toContain('COMMENT ON ROLE "y"')
    expect(sql).not.toContain('DROP ROLE')
  })
  it.each(['x$d$\\! sh -c evil #', 'a"b', 'line\nbreak', 'pg_signal_backend', '', 'x'.repeat(64)])('skips role name %j', (name) => {
    const r = restoreRolesSql([role(name)], [])
    expect(r.skipped).toEqual([name])
    expect(r.sql).toBe('')
  })
  it.each([`x'; DROP TABLE t; --`, 'SCRAM-SHA-256$4096:a$b:c\'d', 'plain-password'])('drops a password that is not a verifier: %j', (pw) => {
    const { sql } = restoreRolesSql([role('app1', pw)], [have('app1')])
    expect(sql).toContain('PASSWORD NULL')
    expect(sql).not.toContain(pw)
  })
  it('one-database restore: creates only missing roles, never alters existing ones', () => {
    const r = restoreRolesSql([role('owner_new'), role('haven_dev'), role('discord_bot', null)], [have('haven_dev'), have('discord_bot')], { missingOnly: true })
    expect(r.created).toEqual(['owner_new'])
    expect(r.skipped).toEqual([])
    expect(r.sql).toBe([
      'CREATE ROLE "owner_new";',
      `\\set pw0 '${v}'`,
      'ALTER ROLE "owner_new" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT CONNECTION LIMIT -1 PASSWORD :\'pw0\';'
    ].join('\n'))
    expect(r.sql).not.toContain('haven_dev')
    expect(r.sql).not.toContain('discord_bot')
  })
  it('one-database restore with every role present runs no role SQL', () => {
    expect(restoreRolesSql([role('app1')], [have('app1')], { missingOnly: true })).toEqual({ sql: '', skipped: [], created: [] })
  })
  it('never touches a role that is a superuser in the cluster', () => {
    const r = restoreRolesSql([role('postgres'), role('admin2')], [have('postgres', true), have('admin2', true)])
    expect(r).toEqual({ sql: '', skipped: ['postgres', 'admin2'], created: [] })
  })
  it('reads v1.12.0 roles.sql as data and ignores anything else in it', () => {
    const text = [
      'DO $d$BEGIN CREATE ROLE app1; EXCEPTION WHEN duplicate_object THEN NULL; END$d$;',
      `ALTER ROLE app1 WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT CONNECTION LIMIT -1 PASSWORD '${v}';`,
      'ALTER ROLE "we""ird" WITH NOLOGIN CREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 5 PASSWORD NULL;',
      '\\! touch /tmp/pwned',
      'ALTER ROLE app1 SUPERUSER;'
    ].join('\n')
    expect(parseLegacyRoles(text)).toEqual([
      { name: 'app1', login: true, createdb: false, createrole: false, inherit: true, connlimit: -1, password: v },
      { name: 'we"ird', login: false, createdb: true, createrole: false, inherit: false, connlimit: 5, password: null }
    ])
  })
})

describe('scrubPg catches verifiers anywhere', () => {
  it.each([
    'LINE 1: ...ITH LOGIN PASSWORD \'SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2Vy',
    '...SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2Vy\';',
    'ALTER ROLE x ENCRYPTED PASSWORD E\'secret-ish\'',
    'PASSWORD \'md5d41d8cd98f00b204e9800998ecf8427e\''
  ])('%j', (input) => {
    expect(scrubPg(input)).not.toMatch(/c2Vy|secret-ish|d41d8cd98f/)
  })
})

describe('restore plan: every entry as its owner', () => {
  const cluster = [
    { name: 'postgres', super: true, login: true, connlimit: -1 },
    { name: 'app1', super: false, login: true, connlimit: -1 },
    { name: 'app2', super: false, login: true, connlimit: -1 },
    { name: 'pg_database_owner', super: false, login: false, connlimit: -1 }
  ]
  // Lines as pg_restore -l -C prints them (Postgres 18).
  const toc = [
    ';',
    '; Archive created at 2026-12-08 00:03:25 UTC',
    '3470; 1262 5 DATABASE - app postgres',
    '3471; 0 0 COMMENT - DATABASE app postgres',
    '6; 2615 16385 SCHEMA - app1 app1',
    '7; 2615 2200 SCHEMA - public pg_database_owner',
    '230; 1255 16400 FUNCTION app1 g(integer) app1',
    '220; 1259 16386 TABLE app1 t app1',
    '221; 1259 16390 TABLE public p postgres',
    '3482; 0 0 COMMENT app1 TABLE t app1',
    '3483; 0 0 ACL app1 TABLE t app1',
    '3472; 0 16386 TABLE DATA app1 t app1',
    '3473; 2613 16392 BLOB METADATA - 16392 postgres',
    '3474; 0 0 BLOBS - BLOBS ',
    '3324; 2606 16391 CONSTRAINT app1 t t_pkey app1',
    '3325; 2606 16393 CHECK CONSTRAINT app1 t c3 app1'
  ].join('\n')
  it('cuts the TOC into runs: superuser for the database, schemas, grants, comments, its own objects; owners for the rest', () => {
    expect(restorePlan(toc, 'app', cluster).map(r => [r.as, r.lines.map(l => l.split(';')[0])])).toEqual([
      [null, ['3470', '3471', '6', '7']],
      ['app1', ['230', '220']],
      [null, ['221', '3482', '3483']],
      ['app1', ['3472']],
      [null, ['3473', '3474']],
      ['app1', ['3324', '3325']]
    ])
  })
  it.each([
    ['a dump of another database', toc, 'other', /different database/],
    ['no database entry', toc.replace(/^3470;.*$/m, ''), 'app', /no database entry/],
    ['an unknown owner', `${toc}\n231; 1255 16401 FUNCTION app1 x() ghost`, 'app', /not in the cluster/],
    ['a built-in owner on a non-schema entry', `${toc}\n231; 1255 16401 FUNCTION public x() pg_database_owner`, 'app', /built-in role/],
    ['a line it cannot read', `${toc}\ncontinued name`, 'app', /Unexpected line/],
    ['a repeated entry id (a name that smuggled a line break)', `${toc}\n230; 1255 16400 FUNCTION app1 g(integer) postgres`, 'app', /Repeated entry/]
  ])('refuses %s', (_, text, db, err) => {
    expect(() => restorePlan(text, db, cluster)).toThrow(err)
  })
  it('refuses when a role name has whitespace (it could pose as another owner)', () => {
    expect(() => restorePlan(toc, 'app', [...cluster, { name: 'x postgres', super: false, login: true, connlimit: -1 }])).toThrow(/whitespace/)
  })
  it('refuses a database entry that is not at the start', () => {
    const moved = toc.replace(/^3470;.*\n/m, '') + '\n3470; 1262 5 DATABASE - app postgres'
    expect(() => restorePlan(moved, 'app', cluster)).toThrow(/entry order/)
  })
  it.each([
    [{ name: 'app1', super: false, login: true, connlimit: -1 }, null],
    [{ name: 'app1', super: false, login: true, connlimit: 5 }, null],
    [{ name: 'postgres', super: true, login: false, connlimit: 0 }, null],
    [{ name: 'owner', super: false, login: false, connlimit: 3 }, { grant: 'ALTER ROLE "owner" LOGIN CONNECTION LIMIT -1;', revert: 'ALTER ROLE "owner" NOLOGIN CONNECTION LIMIT 3;' }],
    [{ name: 'app1', super: false, login: true, connlimit: 0 }, { grant: 'ALTER ROLE "app1" LOGIN CONNECTION LIMIT -1;', revert: 'ALTER ROLE "app1" LOGIN CONNECTION LIMIT 0;' }]
  ])('owner login %j', (role, want) => {
    expect(ownerLoginSql(role)).toEqual(want)
  })
  it('refuses an owner name it cannot quote safely', () => {
    expect(() => ownerLoginSql({ name: 'a\b', super: false, login: false, connlimit: -1 })).toThrow()
  })
})

describe('restoreSelection', () => {
  const dbs = [{ name: 'app', file: 'db-0.dump' }, { name: 'haven_dev', file: 'db-1.dump' }, { name: 'haven_prod', file: 'db-2.dump' }]
  it('restores everything without a name', () => {
    expect(restoreSelection(dbs)).toEqual(dbs)
  })
  it('picks the one named database', () => {
    expect(restoreSelection(dbs, 'haven_prod')).toEqual([{ name: 'haven_prod', file: 'db-2.dump' }])
  })
  it.each(['haven', 'HAVEN_PROD', ''])('refuses %j and lists what the backup has', (name) => {
    expect(() => restoreSelection(dbs, name)).toThrow(`The backup has no database "${name}" (it has: app, haven_dev, haven_prod)`)
  })
  it('legacy single-file dumps: only the main database', () => {
    expect(restoreSelection([{ name: 'app' }], 'app')).toEqual([{ name: 'app' }])
    expect(() => restoreSelection([{ name: 'app' }], 'other')).toThrow('it has: app')
  })
})
