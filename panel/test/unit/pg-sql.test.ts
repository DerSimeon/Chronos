import { describe, expect, it, vi } from 'vitest'
import {
  connectionUrl, createDatabaseSql, DB_VAR, parseLegacyRoles, restoreRolesSql, rollbackLoginSql, createRoleSql, createSchemaLoginSql, deleteLoginSql, generatePgPassword, ident,
  loginsOf, loginVar, pairNetwork, pgNameIssue, pgPasswordSchema, scramVerifier, scrubPg
} from '../../server/utils/pg-sql'
import { NETWORK_NAME } from '../../server/utils/network-rules'

vi.stubGlobal('DB_VAR', DB_VAR)
vi.stubGlobal('seal', (s: string) => `sealed:${s}`)
vi.stubGlobal('createError', (o: { statusCode: number }) => Object.assign(new Error('err'), o))
const { mergeVars, varSchema, isDbVar } = await import('../../server/utils/stacks')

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
  const role = (name: string, password: string | null = v) => ({ name, login: true, createdb: false, createrole: false, inherit: true, connlimit: -1, password })
  it('creates missing roles, updates existing ones, passes verifiers as psql variables', () => {
    const { sql, skipped } = restoreRolesSql([role('app1'), role('app2', null)], ['app2'])
    expect(skipped).toEqual([])
    expect(sql).toBe([
      'CREATE ROLE "app1";',
      `\\set pw0 '${v}'`,
      'ALTER ROLE "app1" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT CONNECTION LIMIT -1 PASSWORD :\'pw0\';',
      'ALTER ROLE "app2" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT CONNECTION LIMIT -1 PASSWORD NULL;'
    ].join('\n'))
  })
  it.each(['x$d$\\! sh -c evil #', 'a"b', 'line\nbreak', 'pg_signal_backend', '', 'x'.repeat(64)])('skips role name %j', (name) => {
    const r = restoreRolesSql([role(name)], [])
    expect(r.skipped).toEqual([name])
    expect(r.sql).toBe('')
  })
  it.each([`x'; DROP TABLE t; --`, 'SCRAM-SHA-256$4096:a$b:c\'d', 'plain-password'])('drops a password that is not a verifier: %j', (pw) => {
    const { sql } = restoreRolesSql([role('app1', pw)], ['app1'])
    expect(sql).toContain('PASSWORD NULL')
    expect(sql).not.toContain(pw)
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
