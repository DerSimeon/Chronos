import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import * as z from 'zod'

/**
 * Pure rules for Postgres login management (M9): names, passwords, SCRAM verifiers and the psql scripts that run
 * inside the stack's database container. No Nitro imports, so unit tests load this directly.
 */

export const PG_NAME = /^[a-z_][a-z0-9_]{0,62}$/
const RESERVED = new Set(['postgres', 'public', 'information_schema', 'template0', 'template1', 'pg_database_owner'])

/** Why `name` can't be a new login/schema/database name, or null. `taken` = existing roles, databases, the superuser. */
export function pgNameIssue(name: string, taken: readonly string[] = []): string | null {
  if (!PG_NAME.test(name)) return 'Lowercase letters, digits and _ only, not starting with a digit, at most 63'
  if (RESERVED.has(name) || name.startsWith('pg_')) return 'Reserved name'
  if (taken.includes(name)) return 'Already exists'
  return null
}

/** Printable ASCII only: SASLprep leaves it unchanged, so the verifier the panel computes is the one Postgres checks. */
export const pgPasswordSchema = z.string().min(8).max(128).regex(/^[\x20-\x7E]+$/, 'Printable ASCII only')

export const generatePgPassword = () => randomBytes(32).toString('base64url')

/** SCRAM-SHA-256 verifier as Postgres stores it (RFC 5802/7677); Postgres takes it as-is in `PASSWORD '...'`. */
export function scramVerifier(password: string, salt = randomBytes(16), iterations = 4096) {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256')
  const clientKey = createHmac('sha256', salted).update('Client Key').digest()
  const storedKey = createHash('sha256').update(clientKey).digest()
  const serverKey = createHmac('sha256', salted).update('Server Key').digest()
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`
}

/** psql `\set` value: single-quoted; anything that could end it or the line is refused (verifiers never contain these). */
function setVar(name: string, value: string) {
  if (/['\\\n\r\0]/.test(value)) throw new Error(`Unsafe value for ${name}`)
  return `\\set ${name} '${value}'`
}

/** Identifiers are validated by the callers; quoting is a second guard. */
export const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

/** Psql error output (and anything else headed for logs) without password literals. */
export const scrubPg = (s: string) => s
  .replace(/PASSWORD\s+E?'[^']*'?/gi, 'PASSWORD \'***\'')
  // error context (LINE n: ...) can cut a statement anywhere: drop verifiers on their own too
  .replace(/SCRAM-SHA-256\$[^\s']*/g, '***')
  .replace(/md5[0-9a-f]{32}/g, '***')

/** Schema mode: role + schema named after it in the stack's database (the default search_path "$user" finds it). */
export function createSchemaLoginSql(name: string, verifier: string) {
  const u = ident(name)
  return [
    setVar('pw', verifier),
    'BEGIN;',
    `CREATE ROLE ${u} LOGIN PASSWORD :'pw';`,
    `CREATE SCHEMA ${u} AUTHORIZATION ${u};`,
    // Default since PG 15; explicit so older images isolate logins the same way.
    'REVOKE CREATE ON SCHEMA public FROM PUBLIC;',
    'COMMIT;'
  ].join('\n')
}

/** Database mode, step 1 (CREATE DATABASE can't share a transaction with it). */
export function createRoleSql(name: string, verifier: string) {
  return [setVar('pw', verifier), `CREATE ROLE ${ident(name)} LOGIN PASSWORD :'pw';`].join('\n')
}

/** Database mode, step 2: a database owned by the role that nobody else may connect to. */
export function createDatabaseSql(name: string) {
  const u = ident(name)
  return [`CREATE DATABASE ${u} OWNER ${u};`, `REVOKE CONNECT ON DATABASE ${u} FROM PUBLIC;`].join('\n')
}

/** Schemas logins whose schemas live in `database`: dropping it would strand them (their marker would name nothing). */
export const schemasLoginsIn = (inv: PgInventory, home: string, database: string) =>
  loginsOf(inv, home).filter(l => l.mode === 'schemas' && l.database === database).map(l => l.name)

/** Tables, views, sequences outside the system schemas, as one number (run in the database to take over). */
export const userObjectsSql = `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f');`

/** Take over: an existing database (superuser-owned, see adoptIssue) gets a new login as owner, closed to others. */
export function adoptDatabaseSql(name: string, verifier: string) {
  const u = ident(name)
  return [setVar('pw', verifier), `CREATE ROLE ${u} LOGIN PASSWORD :'pw';`, `ALTER DATABASE ${u} OWNER TO ${u};`, `REVOKE CONNECT ON DATABASE ${u} FROM PUBLIC;`].join('\n')
}
export const rollbackAdoptSql = (name: string, superuser: string) => `ALTER DATABASE ${ident(name)} OWNER TO ${ident(superuser)};\nDROP ROLE IF EXISTS ${ident(name)};`

/** Why `name` can't be taken over, or null: only a superuser-owned database other than the main one and postgres. */
export function adoptIssue(name: string, inv: PgInventory, home: string, superuser: string): string | null {
  const d = inv.databases.find(x => x.name === name)
  if (!d) return `No database ${name}`
  if (name === home) return 'The main database cannot be taken over'
  if (name === 'postgres') return 'postgres cannot be taken over'
  if (d.owner !== superuser) return `${name} is owned by ${d.owner}`
  return null
}

/** Schemas login: run connected to `database`. One transaction, so a failure leaves nothing behind. */
export function createSchemasLoginSql(name: string, verifier: string, database: string, schemas: readonly string[]) {
  const u = ident(name)
  return [
    setVar('pw', verifier),
    'BEGIN;',
    `CREATE ROLE ${u} LOGIN PASSWORD :'pw';`,
    `GRANT CONNECT ON DATABASE ${ident(database)} TO ${u};`,
    ...schemas.map(s => `CREATE SCHEMA ${ident(s)} AUTHORIZATION ${u};`),
    // The marker is fixed text plus a name that passed the inventory lookup; quotes doubled as a second guard.
    `COMMENT ON ROLE ${u} IS '${schemasMarker(database).replaceAll('\'', '\'\'')}';`,
    'COMMIT;'
  ].join('\n')
}

/** Everything the role owns in the connected database (its schemas with their tables), and its grants there. */
export const dropOwnedSql = (name: string) => `DROP OWNED BY ${ident(name)};`

export const dropRoleSql = (name: string) => `DROP ROLE IF EXISTS ${ident(name)};`

/** Undo a login that was just created (its schema/database is new and empty). One statement at a time: DROP DATABASE can't be in a transaction. */
export function rollbackLoginSql(name: string, mode: 'schema' | 'database') {
  const u = ident(name)
  return [mode === 'schema' ? `DROP SCHEMA IF EXISTS ${u} CASCADE;` : `DROP DATABASE IF EXISTS ${u};`, `DROP ROLE IF EXISTS ${u};`].join('\n')
}

export const dropSchemaSql = (name: string) => `DROP SCHEMA ${ident(name)} CASCADE;`
/** Own statement (no transaction), run from another database; FORCE ends open sessions first (PG 13+). */
export const dropDatabaseSql = (name: string) => `DROP DATABASE ${ident(name)} WITH (FORCE);`

/**
 * Why a database (cluster) or schema (of `home`) may not be dropped, or null. Names are looked up exactly in the
 * inventory, so leftovers with names Chronos wouldn't create still qualify. A Chronos login's data goes only with
 * its login: dropped alone, the login would no longer look like one Chronos made and could not be deleted.
 */
export function dropIssue(kind: 'database' | 'schema', name: string, inv: PgInventory, home: string): { code: 'not_found' | 'protected', message: string } | null {
  const list = kind === 'database' ? inv.databases : inv.schemas
  if (!list.some(x => x.name === name)) return { code: 'not_found', message: `No ${kind} ${name}` }
  if (kind === 'database' && (name === home || name === 'postgres')) return { code: 'protected', message: `${name} is a system database` }
  if (kind === 'schema' && name === 'public') return { code: 'protected', message: 'public is a system schema' }
  const logins = loginsOf(inv, home)
  if (logins.some(l => l.name === name && l.mode === kind)) {
    return { code: 'protected', message: `${name} belongs to login ${name}: delete the login with its data` }
  }
  const tenants = kind === 'database' ? schemasLoginsIn(inv, home, name) : []
  if (tenants.length) return { code: 'protected', message: `${name} holds the schemas of login ${tenants.join(', ')}: delete those logins first` }
  const owner = kind === 'schema' ? inv.schemas.find(x => x.name === name)!.owner : null
  if (owner && logins.some(l => l.name === owner && l.mode !== 'other')) {
    return { code: 'protected', message: `${name} belongs to login ${owner}: delete the login with its data` }
  }
  return null
}

/**
 * Delete login: hand everything the role owns in each database to the superuser, drop its grants, then the role.
 * Data stays. Databases with names psql's \c can't take safely are skipped (DROP ROLE then names what is left).
 */
export function deleteLoginSql(name: string, superuser: string, databases: readonly string[]) {
  const u = ident(name)
  const lines: string[] = []
  for (const d of databases.filter(d => /^[A-Za-z0-9_-]+$/.test(d))) {
    lines.push(`\\c ${ident(d)}`, 'BEGIN;', `REASSIGN OWNED BY ${u} TO ${ident(superuser)};`, `DROP OWNED BY ${u};`, 'COMMIT;')
  }
  lines.push(`DROP ROLE ${u};`) // roles are cluster-wide: any database will do
  return lines.join('\n')
}

/** One JSON line: databases, non-system roles and schemas of the connected database. */
export const inventorySql = `SELECT json_build_object(
  'databases', (SELECT coalesce(json_agg(json_build_object('name', d.datname, 'owner', r.rolname, 'sizeBytes', pg_database_size(d.oid), 'connectable', d.datallowconn) ORDER BY d.datname), '[]')
    FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE NOT d.datistemplate),
  'roles', (SELECT coalesce(json_agg(json_build_object('name', rolname, 'login', rolcanlogin, 'superuser', rolsuper, 'comment', shobj_description(oid, 'pg_authid')) ORDER BY rolname), '[]')
    FROM pg_roles WHERE rolname !~ '^pg_'),
  'schemas', (SELECT coalesce(json_agg(json_build_object('name', n.nspname, 'owner', r.rolname) ORDER BY n.nspname), '[]')
    FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
);`

export const inventorySchema = z.object({
  databases: z.array(z.object({ name: z.string(), owner: z.string(), sizeBytes: z.number(), connectable: z.boolean() })),
  roles: z.array(z.object({ name: z.string(), login: z.boolean(), superuser: z.boolean(), comment: z.string().nullish() })),
  schemas: z.array(z.object({ name: z.string(), owner: z.string() }))
})
export type PgInventory = z.infer<typeof inventorySchema>

export interface PgLogin { name: string, mode: 'schema' | 'database' | 'schemas' | 'other', database: string }

/** Role comment marking a schemas login (its schemas live in `database`): the record lives in Postgres, not in Chronos. */
export const schemasMarker = (database: string) => `chronos:schemas:${database}`
const MARKER = /^chronos:schemas:(.{1,63})$/

/**
 * Non-superuser logins, and how each was set up: own database, own schema in `home`, schemas in a database (role
 * comment), or neither (made elsewhere). A marker naming postgres or a missing database counts as made elsewhere.
 */
export function loginsOf(inv: PgInventory, home: string): PgLogin[] {
  return inv.roles.filter(r => r.login && !r.superuser).map((r) => {
    if (inv.databases.some(d => d.name === r.name && d.owner === r.name)) return { name: r.name, mode: 'database' as const, database: r.name }
    if (inv.schemas.some(s => s.name === r.name && s.owner === r.name)) return { name: r.name, mode: 'schema' as const, database: home }
    const db = MARKER.exec(r.comment ?? '')?.[1]
    if (db && db !== 'postgres' && inv.databases.some(d => d.name === db)) return { name: r.name, mode: 'schemas' as const, database: db }
    return { name: r.name, mode: 'other' as const, database: home }
  })
}

/**
 * Roles for pg backups, as data (manifest.json): non-superuser roles (no pg_*, not the bootstrap superuser) with
 * their password verifiers. Not pg_dumpall -g: that would also reset the superuser's password to the old one.
 * Never SQL text: a restore runs as superuser, so the panel rebuilds the statements (restoreRolesSql) from checked
 * fields. Memberships are not carried.
 */
export const rolesDumpSql = `SELECT coalesce(json_agg(json_build_object(
  'name', rolname, 'login', rolcanlogin, 'createdb', rolcreatedb, 'createrole', rolcreaterole,
  'inherit', rolinherit, 'connlimit', rolconnlimit, 'password', rolpassword, 'comment', shobj_description(oid, 'pg_authid')) ORDER BY rolname), '[]')
FROM pg_authid WHERE NOT rolsuper AND rolname !~ '^pg_' AND oid <> 10;`

export const backupRoleSchema = z.object({
  name: z.string(),
  login: z.boolean(),
  createdb: z.boolean(),
  createrole: z.boolean(),
  inherit: z.boolean(),
  connlimit: z.number().int().min(-1).max(1_000_000),
  password: z.string().nullable(),
  comment: z.string().nullish()
})
export type BackupRole = z.infer<typeof backupRoleSchema>

/** Role names and stored passwords a restore will apply; anything else is skipped and logged. */
const SAFE_ROLE = /^[A-Za-z0-9_.@-]{1,63}$/
const SAFE_MARKER = /^chronos:schemas:[A-Za-z0-9_-]{1,63}$/
const VERIFIER = /^(SCRAM-SHA-256\$\d{1,7}:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+|md5[0-9a-f]{32})$/

/**
 * The script that brings backed-up roles back (missing ones created, all get attributes and password from the
 * backup), plus the names it skipped. Nothing from the archive is used as SQL: names are checked and quoted,
 * verifiers checked and passed as psql variables. A role that is a superuser in the cluster is never touched
 * (a tampered backup could otherwise set its password). `missingOnly` (one-database restore): roles that exist are
 * left alone entirely, so other databases' logins keep their current passwords and attributes; `created` names
 * the roles the script creates.
 */
export function restoreRolesSql(roles: readonly BackupRole[], cluster: readonly ClusterRole[], { missingOnly = false } = {}) {
  const lines: string[] = []
  const skipped: string[] = []
  const created: string[] = []
  roles.forEach((r, i) => {
    const have = cluster.find(c => c.name === r.name)
    if (!SAFE_ROLE.test(r.name) || r.name.startsWith('pg_') || have?.super) return skipped.push(r.name)
    if (have && missingOnly) return
    const u = ident(r.name)
    if (!have) {
      lines.push(`CREATE ROLE ${u};`)
      created.push(r.name)
    }
    const attrs = [r.login ? 'LOGIN' : 'NOLOGIN', r.createdb ? 'CREATEDB' : 'NOCREATEDB', r.createrole ? 'CREATEROLE' : 'NOCREATEROLE', r.inherit ? 'INHERIT' : 'NOINHERIT', `CONNECTION LIMIT ${r.connlimit}`]
    if (r.password && VERIFIER.test(r.password)) {
      lines.push(setVar(`pw${i}`, r.password), `ALTER ROLE ${u} WITH ${attrs.join(' ')} PASSWORD :'pw${i}';`)
    } else {
      lines.push(`ALTER ROLE ${u} WITH ${attrs.join(' ')} PASSWORD NULL;`)
    }
    // Only the schemas marker comes back (it makes the login Chronos's), in its strict shape, as a psql variable.
    if (r.comment && SAFE_MARKER.test(r.comment)) lines.push(setVar(`c${i}`, r.comment), `COMMENT ON ROLE ${u} IS :'c${i}';`)
  })
  return { sql: lines.join('\n'), skipped, created }
}

/**
 * The archive's databases a restore goes through: all of them, or with `only` just that one. Throws (before anything
 * is dropped) when the archive has no such database, naming the ones it has.
 */
export function restoreSelection<T extends { name: string }>(databases: readonly T[], only?: string): readonly T[] {
  if (only === undefined) return databases
  const d = databases.filter(x => x.name === only)
  if (!d.length) throw new Error(`The backup has no database "${only}" (it has: ${databases.map(x => x.name).join(', ') || 'none'})`)
  return d
}

/**
 * Roles from a v1.12.0 backup's roles.sql, read as data: only lines in the exact shape that version wrote are
 * taken (the DO blocks around them are ignored), so the file is never executed.
 */
export function parseLegacyRoles(text: string): BackupRole[] {
  const re = /^ALTER ROLE ("(?:[^"]|"")+"|[a-z_][a-z0-9_$]*) WITH (NO)?LOGIN (NO)?CREATEDB (NO)?CREATEROLE (NO)?INHERIT CONNECTION LIMIT (-?\d+) PASSWORD (?:'([^']*)'|NULL);$/
  return text.split('\n').flatMap((line) => {
    const m = re.exec(line)
    if (!m) return []
    const name = m[1]!.startsWith('"') ? m[1]!.slice(1, -1).replace(/""/g, '"') : m[1]!
    return [{ name, login: !m[2], createdb: !m[3], createrole: !m[4], inherit: !m[5], connlimit: Number(m[6]), password: m[7] ?? null }]
  })
}

/** Roles in the cluster, as JSON (parse with clusterRoleSchema). */
export const clusterRolesSql = `SELECT coalesce(json_agg(json_build_object('name', rolname, 'super', rolsuper, 'login', rolcanlogin, 'connlimit', rolconnlimit)), '[]') FROM pg_roles;`
export const clusterRoleSchema = z.object({ name: z.string(), super: z.boolean(), login: z.boolean(), connlimit: z.number().int() })
export type ClusterRole = z.infer<typeof clusterRoleSchema>

/**
 * Entry types the superuser restores whatever their owner: they create containers and settings and run no code
 * a login wrote (the database itself, schemas a login may not create, extensions, grants, comments, large objects).
 */
const SUPERUSER_ENTRY = /^(ENCODING|STDSTRINGS|SEARCHPATH|DATABASE PROPERTIES|DATABASE|SCHEMA|EXTENSION|ACL|COMMENT|DEFAULT ACL|BLOB METADATA|BLOBS) /

/**
 * How to restore one database from its dump's table of contents (`pg_restore -l`): the entries in TOC order, cut
 * into runs that share a connection. `as: null` = the superuser; otherwise the entries' owner, over a connection
 * authenticated as that owner, so nothing a login wrote (CHECKs, domain checks, defaults, index expressions,
 * casts) ever runs in a session that could switch to the superuser. Throws rather than guess.
 * TOC line: `<id>; <catalog oid> <oid> <TYPE> <schema> <name> <owner>` (owner may be empty).
 */
export function restorePlan(toc: string, dbName: string, roles: readonly ClusterRole[]) {
  // The owner is the line's last word: a role name with whitespace could pose as another role.
  if (roles.some(r => /\s/.test(r.name))) throw new Error('A role name contains whitespace; restore it by hand')
  const byName = new Map(roles.map(r => [r.name, r]))
  const runs: { as: string | null, lines: string[] }[] = []
  let sawDatabase = false
  const ids = new Set<string>()
  for (const line of toc.split('\n')) {
    if (!line || line.startsWith(';')) continue
    const m = /^\d+; \d+ \d+ (.+)$/.exec(line)
    if (!m) throw new Error('Unexpected line in the dump\'s table of contents')
    const rest = m[1]!
    // A name that smuggled a line break into the listing would show up as a second line with a repeated id.
    const id = line.slice(0, line.indexOf(';'))
    if (ids.has(id)) throw new Error('Repeated entry in the dump\'s table of contents')
    ids.add(id)
    const owner = rest.endsWith(' ') ? '' : rest.slice(rest.lastIndexOf(' ') + 1)
    if (rest.startsWith('DATABASE - ')) {
      if (rest.slice('DATABASE - '.length, rest.length - owner.length - 1) !== dbName) throw new Error('The dump is of a different database than the backup says')
      if (runs.length > 1 || runs[0]?.as) throw new Error('Unexpected entry order in the dump')
      sawDatabase = true
    }
    let as: string | null = null
    if (!SUPERUSER_ENTRY.test(rest) && owner) {
      const role = byName.get(owner)
      if (!role) throw new Error('The dump names an owner that is not in the cluster')
      if (!role.super) {
        if (role.name.startsWith('pg_')) throw new Error('The dump has objects owned by a built-in role')
        as = role.name
      }
    }
    const last = runs.at(-1)
    if (last && last.as === as) last.lines.push(line)
    else runs.push({ as, lines: [line] })
  }
  if (!sawDatabase) throw new Error('The dump has no database entry')
  return runs
}

/** Lets an owner log in over the local socket for its data load (NOLOGIN or CONNECTION LIMIT 0), and the way back. */
export function ownerLoginSql(r: ClusterRole) {
  if (r.super || (r.login && r.connlimit !== 0)) return null
  if (!SAFE_ROLE.test(r.name)) throw new Error('Table owner with an unsupported name')
  const u = ident(r.name)
  return { grant: `ALTER ROLE ${u} LOGIN CONNECTION LIMIT -1;`, revert: `ALTER ROLE ${u} ${r.login ? 'LOGIN' : 'NOLOGIN'} CONNECTION LIMIT ${r.connlimit};` }
}

/** Databases a pg backup dumps (one name per line). */
export const databasesSql = `SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname;`

/** Secret var on the database stack that holds a login's connection URL (names of this shape are reserved, see mergeVars). */
export const DB_VAR_PREFIX = 'CHRONOS_DB_'
export const DB_VAR = /^CHRONOS_DB_[A-Z0-9_]+_URL$/
export const loginVar = (name: string) => `${DB_VAR_PREFIX}${name.toUpperCase()}_URL`

export function connectionUrl(o: { user: string, password: string, host: string, port?: number, database: string }) {
  return `postgres://${encodeURIComponent(o.user)}:${encodeURIComponent(o.password)}@${o.host}:${o.port ?? 5432}/${encodeURIComponent(o.database)}`
}

/** Shared network for one database stack + app stack pair (fits NETWORK_NAME). */
export const pairNetwork = (dbStackId: string, targetStackId: string) => `pg-${dbStackId.slice(0, 8)}-${targetStackId.slice(0, 8)}`

// --- read-only queries (query_database) ------------------------------------------------------------------------------

/** A role or database name for the query setting: any existing one, also names this panel would not create. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what the name must not hold
const pgAnyName = z.string().min(1).regex(/^[^\x00-\x1f\x7f]+$/).refine(s => Buffer.byteLength(s) <= 63, 'At most 63 bytes')

/** `Stack.queryAccess`: the one role and database query_database may use. */
export const queryAccessSchema = z.object({ role: pgAnyName, database: pgAnyName })
export type QueryAccess = z.infer<typeof queryAccessSchema>

/** null = nothing (valid) configured, so queries are refused. */
export const queryAccessOf = (stack: { queryAccess: unknown }): QueryAccess | null => queryAccessSchema.safeParse(stack.queryAccess).data ?? null

/** The connected role's attributes as JSON, read over its own connection before any user SQL. */
export const queryRoleSql = `SELECT pg_catalog.json_build_object(
  'superuser', r.rolsuper, 'createrole', r.rolcreaterole, 'createdb', r.rolcreatedb, 'replication', r.rolreplication, 'bypassrls', r.rolbypassrls,
  'member', EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid))
FROM pg_catalog.pg_roles r WHERE r.rolname = session_user`

export const queryRoleSchema = z.object({ superuser: z.boolean(), createrole: z.boolean(), createdb: z.boolean(), replication: z.boolean(), bypassrls: z.boolean(), member: z.boolean() })

/** Why a role must not run queries ("Role x ..."), or null. Membership counts even with NOINHERIT: SET ROLE would work. */
export function queryRoleIssue(r: z.infer<typeof queryRoleSchema>): string | null {
  if (r.superuser) return 'is a superuser'
  const has = (['createrole', 'createdb', 'replication', 'bypassrls'] as const).filter(k => r[k])
  if (has.length) return `has ${has.join(', ').toUpperCase()}`
  return r.member ? 'is a member of another role' : null
}

/** Tables and columns the connected role can SELECT, one row per column. */
export const readableColumnsSql = `SELECT n.nspname, c.relname,
  CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END,
  a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod)
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  AND pg_catalog.has_schema_privilege(n.oid, 'USAGE') AND pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT')
ORDER BY n.nspname, c.relname, a.attnum`

/** readableColumnsSql's rows, grouped per table. */
export function readableTables(rows: readonly (string | null)[][]) {
  const tables = new Map<string, { schema: string, name: string, kind: string, columns: { name: string, type: string }[] }>()
  for (const [schema, name, kind, column, type] of rows as string[][]) {
    const key = JSON.stringify([schema, name])
    if (!tables.has(key)) tables.set(key, { schema: schema!, name: name!, kind: kind!, columns: [] })
    tables.get(key)!.columns.push({ name: column!, type: type! })
  }
  return [...tables.values()]
}
