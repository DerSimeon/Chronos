import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type Docker from 'dockerode'
import tarStream from 'tar-stream'
import * as z from 'zod'
import { backupRoleSchema, clusterRoleSchema, clusterRolesSql, databasesSql, ident, ownerLoginSql, parseLegacyRoles, restorePlan, restoreRolesSql, restoreSelection, rolesDumpSql, scrubPg, type BackupRole } from '../../utils/pg-sql'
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

// eslint-disable-next-line no-control-regex -- control characters are exactly what the name must not hold
const databasesEntry = z.array(z.object({ name: z.string().regex(/^[^\x00-\x1f\\"]{1,63}$/), file: z.string().regex(/^db-\d+\.dump$/) })).max(10_000)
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

/** Single-database backups from before M9: a bare pg_dump -Fc file of the main database, not a tar. */
async function isLegacyDump(file: string) {
  const fh = await open(file, 'r')
  const head = Buffer.alloc(5)
  await fh.read(head, 0, 5, 0).finally(() => fh.close())
  return head.toString() === 'PGDMP'
}

/** Database names in a pg backup, from its manifest (the first tar entry); null for a pre-M9 single-file dump (only the main database). */
export async function pgBackupDatabases(rel: string): Promise<string[] | null> {
  if (await isLegacyDump(abs(rel))) return null
  const extract = tarStream.extract()
  const src = createReadStream(abs(rel))
  src.on('error', e => extract.destroy(e))
  src.pipe(extract)
  try {
    for await (const entry of extract) {
      if (entry.header.name === 'manifest.json') return manifestSchema.parse(JSON.parse(await readAll(entry))).databases.map(d => d.name)
      entry.resume()
    }
    throw new Error('Backup has no manifest')
  } finally {
    src.destroy()
  }
}

/**
 * Roles first (so owners exist), then each database: its dump's entries in order, every entry restored by its
 * owner over a connection authenticated as that owner (restorePlan). Only the superuser's own entries and those
 * that run no user code (database, schemas, extensions, grants) use the superuser connection. Postgres runs user
 * code in many DDL paths (CHECKs validated in post-data, domain checks on an aggregate's initial value, casts in
 * FK checks), and a session authenticated as the superuser can always SET SESSION AUTHORIZATION back to it, so no
 * login-owned entry ever goes through one. The dump is checked before the old database is dropped.
 * `only`: restore just that database; the others are skipped, and roles that already exist keep their password and
 * attributes (only missing owners are created).
 */
export async function pgRestore(docker: Docker, slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void, only?: string) {
  const maint = 'template1' // never in a backup (templates are skipped), so it can stay connected while databases are dropped
  const sql = (script: string, on = maint) => pgExec(docker, slug, service, user, on, script)
  const clusterRoles = async () => clusterRoleSchema.array().parse(JSON.parse(await sql(clusterRolesSql)))
  const run = async (what: string, cmd: string[], stdin?: Readable) => {
    const out = new PassThrough()
    const chunks: Buffer[] = []
    out.on('data', (b: Buffer) => chunks.push(b))
    try {
      const r = await execIn(docker, slug, service, cmd, { stdin, stdout: out })
      // COPY context lines quote table rows: keep them out of the job log.
      const err = scrubPg(r.stderr).split('\n').filter(l => !/^CONTEXT:\s+COPY /.test(l)).join('\n').trim()
      if (err) log(`${err}\n`)
      if (r.exitCode !== 0) throw new Error(`${what} exited with ${r.exitCode}`)
      return Buffer.concat(chunks).toString()
    } finally {
      stdin?.destroy()
    }
  }
  const applyRoles = async (roles: BackupRole[]) => {
    if (!roles.length) return
    const { sql: script, skipped, created } = restoreRolesSql(roles, await clusterRoles(), { missingOnly: only !== undefined })
    if (skipped.length) log(`skipped ${skipped.length} roles (unsupported names or superusers)\n`)
    if (only !== undefined) log(`created missing roles: ${created.join(', ') || 'none'}; existing roles untouched\n`)
    else log(`restoring ${roles.length - skipped.length} roles\n`)
    if (script) await sql(script)
  }
  const restoreDb = async (name: string, file: string) => {
    const toc = await run(`pg_restore -l ${name}`, ['pg_restore', '-l', '-C'], createReadStream(file)) // -C: lists the DATABASE entry too
    const roles = await clusterRoles()
    const plan = restorePlan(toc, name, roles) // checked before anything is dropped
    log(`pg_restore ${name} (${plan.length} steps)\n`)
    await sql(`DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE);`)
    try {
      for (const [i, step] of plan.entries()) {
        const login = step.as ? ownerLoginSql(roles.find(r => r.name === step.as)!) : null
        if (login) await sql(login.grant)
        try {
          // The entry list goes in a temp file inside the container (stdin carries the dump).
          const list = (await run('mktemp', ['sh', '-c', 'f=$(mktemp) && cat > "$f" && echo "$f"'], Readable.from([step.lines.join('\n') + '\n']))).trim()
          try {
            const target = i === 0 ? ['--create', '-d', dbArg(maint)] : ['-d', dbArg(name)]
            await run(`pg_restore ${name} step ${i + 1}`, ['pg_restore', '-U', step.as ?? user, '--exit-on-error', '-L', list, ...target], createReadStream(file))
          } finally {
            await run('rm', ['rm', '-f', list]).catch(e => log(`could not remove ${list}: ${(e as Error).message}
`))
          }
        } finally {
          // A failed revert must not hide the restore's own error; it is logged loudly instead.
          if (login) await sql(login.revert).catch(e => log(`WARNING: could not take login back from ${step.as}: ${(e as Error).message}\n`))
        }
      }
    } catch (e) {
      log(`restore of ${name} stopped part-way: the database is incomplete\n`)
      throw e
    }
  }

  // Single-database backups from before M9: same owner-by-owner restore.
  if (await isLegacyDump(abs(rel))) {
    restoreSelection([{ name: db }], only)
    return restoreDb(db, abs(rel))
  }

  // Each dump is read several times: staged next to the backup first.
  const parts = `${abs(rel)}.restore`
  await rm(parts, { recursive: true, force: true })
  await mkdir(parts, { recursive: true, mode: 0o700 })
  const extract = tarStream.extract()
  const src = createReadStream(abs(rel))
  src.on('error', e => extract.destroy(e)) // pipe() doesn't forward read errors: the loop below would hang
  src.pipe(extract)
  try {
    let manifest: z.infer<typeof manifestSchema> | null = null
    let selected: readonly { name: string, file: string }[] = []
    for await (const entry of extract) {
      const name = entry.header.name
      if (name === 'manifest.json') {
        manifest = manifestSchema.parse(JSON.parse(await readAll(entry)))
        selected = restoreSelection(manifest.databases, only) // before roles or any drop
        if (only !== undefined) log(`restoring only ${only}; other databases untouched\n`)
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
      const d = selected.find(x => x.file === name)
      if (!d) {
        entry.resume()
        continue
      }
      const file = path.join(parts, d.file)
      await pipeline(Readable.from(entry), createWriteStream(file, { mode: 0o600 }))
      await restoreDb(d.name, file)
      await rm(file, { force: true })
    }
  } finally {
    src.destroy()
    await rm(parts, { recursive: true, force: true })
  }
}
