import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type Docker from 'dockerode'
import tarStream from 'tar-stream'
import * as z from 'zod'
import { backupRoleSchema, databasesSql, parseLegacyRoles, restoreRolesSql, rolesDumpSql, scrubPg, type BackupRole } from '../../utils/pg-sql'
import { abs, execIn, writeHashed } from './backups'

/**
 * libpq `-d` value for a database name: as a conninfo string, so a name holding `=` can't turn into connection
 * settings (a plain `-d` value with `=` is parsed as conninfo).
 */
const dbArg = (name: string) => `dbname='${name.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`

/** Runs a psql script (stdin) as `user` on `db` inside the service; returns stdout. Errors carry psql's scrubbed stderr. */
export async function pgExec(docker: Docker, slug: string, service: string, user: string, db: string, script: string) {
  const out = new PassThrough()
  const chunks: Buffer[] = []
  out.on('data', (b: Buffer) => chunks.push(b))
  const r = await execIn(docker, slug, service, ['psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', dbArg(db), '-f', '-'], { stdin: Readable.from([script]), stdout: out })
  if (r.exitCode !== 0) throw new Error(scrubPg(r.stderr) || `psql exited with ${r.exitCode}`)
  return Buffer.concat(chunks).toString().trim()
}

const databasesEntry = z.array(z.object({ name: z.string(), file: z.string().regex(/^db-\d+\.dump$/) })).max(10_000)
/** chronos-pg-2 carries the roles as data; chronos-pg-1 (v1.12.0) had them in roles.sql, read by parseLegacyRoles. */
const manifestSchema = z.discriminatedUnion('format', [
  z.object({ format: z.literal('chronos-pg-2'), roles: z.array(backupRoleSchema).max(10_000), databases: databasesEntry }),
  z.object({ format: z.literal('chronos-pg-1'), databases: databasesEntry })
])

/**
 * pg backup: a tar of manifest.json (databases, non-superuser roles with password verifiers) and one
 * `pg_dump -Fc` per database. Dumps are staged next to the target first: a tar entry needs its size up front.
 */
export async function pgDump(docker: Docker, slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void) {
  const q = (sql: string) => pgExec(docker, slug, service, user, db, sql)
  const databases = (await q(databasesSql)).split('\n').filter(Boolean)
  const roles = z.array(backupRoleSchema).parse(JSON.parse(await q(rolesDumpSql)))
  const parts = `${abs(rel)}.parts`
  await rm(parts, { recursive: true, force: true })
  await mkdir(parts, { recursive: true, mode: 0o700 })
  try {
    const manifest = { format: 'chronos-pg-2' as const, roles, databases: [] as { name: string, file: string }[] }
    for (const [i, name] of databases.entries()) {
      const file = `db-${i}.dump`
      log(`pg_dump ${name}\n`)
      const out = new PassThrough()
      const [, r] = await Promise.all([
        pipeline(out, createWriteStream(path.join(parts, file), { mode: 0o600 })),
        execIn(docker, slug, service, ['pg_dump', '-Fc', '-U', user, '-d', dbArg(name)], { stdout: out }).catch((e) => {
          out.destroy(e) // ends the file pipeline too
          throw e
        })
      ])
      if (r.stderr) log(`${r.stderr}\n`)
      if (r.exitCode !== 0) throw new Error(`pg_dump ${name} exited with ${r.exitCode}`)
      manifest.databases.push({ name, file })
    }
    log(`roles: ${roles.length}\n`)

    const pack = tarStream.pack()
    const done = writeHashed(rel, Readable.from(pack)) // tar-stream streams are streamx, not Node streams
    done.catch(() => {}) // awaited below; an early failure (disk full) must not be an unhandled rejection meanwhile
    const add = (name: string, data: string) => new Promise<void>((resolve, reject) => pack.entry({ name }, data, e => e ? reject(e) : resolve()))
    await add('manifest.json', JSON.stringify(manifest))
    for (const d of manifest.databases) {
      const p = path.join(parts, d.file)
      const entry = pack.entry({ name: d.file, size: (await stat(p)).size })
      await pipeline(createReadStream(p), entry)
    }
    pack.finalize()
    return await done
  } catch (e) {
    await rm(abs(rel), { force: true })
    throw e
  } finally {
    await rm(parts, { recursive: true, force: true })
  }
}

/** Single-database backups from before M9 (a bare pg_dump -Fc file): restored as they always were. */
async function legacyRestore(docker: Docker, slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void) {
  const r = await execIn(docker, slug, service, ['pg_restore', '--clean', '--if-exists', '--no-owner', '-U', user, '-d', dbArg(db)], { stdin: createReadStream(abs(rel)) })
  if (r.stderr) log(`${r.stderr}\n`)
  if (r.exitCode !== 0) throw new Error(`pg_restore exited with ${r.exitCode}`)
}

/** Small archive entries (manifest, legacy roles.sql) as text; a tampered archive can't make the panel buffer more than 16 MiB. */
async function readAll(s: AsyncIterable<unknown>) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of s) {
    size += (c as Buffer).length
    if (size > 16 * 1024 ** 2) throw new Error('Backup entry too large')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString()
}

/**
 * Roles first (so owners exist), then each database in two passes: the structure as superuser (`--schema-only`:
 * `--clean --if-exists` in place, so open connections don't block it, or `--create` when the database is missing),
 * then the data with each table loaded as its owner (`--use-set-session-authorization`; triggers are switched off
 * as the superuser). Owners are kept. Loading as the superuser would run a login's CHECK or default expressions
 * with superuser rights and let that login make itself a superuser.
 */
export async function pgRestore(docker: Docker, slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void) {
  const fh = await open(abs(rel), 'r')
  const head = Buffer.alloc(5)
  await fh.read(head, 0, 5, 0).finally(() => fh.close())
  if (head.toString() === 'PGDMP') return legacyRestore(docker, slug, service, user, db, rel, log)

  const existing = new Set((await pgExec(docker, slug, service, user, db, 'SELECT datname FROM pg_database;')).split('\n'))
  const applyRoles = async (roles: BackupRole[]) => {
    if (!roles.length) return
    const have = (await pgExec(docker, slug, service, user, db, 'SELECT rolname FROM pg_roles;')).split('\n')
    const { sql, skipped } = restoreRolesSql(roles, have)
    if (skipped.length) log(`skipped ${skipped.length} roles with unsupported names\n`)
    log(`restoring ${roles.length - skipped.length} roles\n`)
    if (sql) await pgExec(docker, slug, service, user, db, sql)
  }
  const restore = async (name: string, args: string[], file: string) => {
    const r = await execIn(docker, slug, service, ['pg_restore', '-U', user, ...args], { stdin: createReadStream(file) })
    if (r.stderr) log(`${r.stderr}\n`)
    if (r.exitCode !== 0) throw new Error(`pg_restore ${name} exited with ${r.exitCode}`)
  }

  // Each dump is read twice (structure, then data): staged next to the backup first.
  const parts = `${abs(rel)}.restore`
  await rm(parts, { recursive: true, force: true })
  await mkdir(parts, { recursive: true, mode: 0o700 })
  const extract = tarStream.extract()
  const src = createReadStream(abs(rel))
  src.on('error', e => extract.destroy(e)) // pipe() doesn't forward read errors: the loop below would hang
  src.pipe(extract)
  try {
    let manifest: z.infer<typeof manifestSchema> | null = null
    for await (const entry of extract) {
      const name = entry.header.name
      if (name === 'manifest.json') {
        manifest = manifestSchema.parse(JSON.parse(await readAll(entry)))
        if (manifest.format === 'chronos-pg-2') await applyRoles(manifest.roles)
        continue
      }
      if (!manifest) throw new Error('Backup has no manifest')
      if (name === 'roles.sql') {
        // v1.12.0 archives: read as data, never executed.
        if (manifest.format === 'chronos-pg-1') await applyRoles(parseLegacyRoles(await readAll(entry)))
        else entry.resume()
        continue
      }
      const d = manifest.databases.find(x => x.file === name)
      if (!d) {
        entry.resume()
        continue
      }
      const file = path.join(parts, d.file)
      await pipeline(Readable.from(entry), createWriteStream(file, { mode: 0o600 }))
      const inPlace = existing.has(d.name)
      log(inPlace ? `pg_restore --clean into ${d.name}\n` : `pg_restore --create ${d.name}\n`)
      await restore(d.name, ['--schema-only', ...(inPlace ? ['--clean', '--if-exists', '-d', dbArg(d.name)] : ['--create', '-d', dbArg(db)])], file)
      await restore(d.name, ['--data-only', '--use-set-session-authorization', '--disable-triggers', `--superuser=${user}`, '-d', dbArg(d.name)], file)
      await rm(file, { force: true })
    }
  } finally {
    src.destroy()
    await rm(parts, { recursive: true, force: true })
  }
}
