import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type Docker from 'dockerode'
import tarStream from 'tar-stream'
import * as z from 'zod'
import { databasesSql, rolesDumpSql, scrubPg } from '../../utils/pg-sql'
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

const manifestSchema = z.object({
  format: z.literal('chronos-pg-1'),
  databases: z.array(z.object({ name: z.string(), file: z.string().regex(/^db-\d+\.dump$/) }))
})

/**
 * pg backup: a tar of manifest.json, roles.sql (non-superuser roles with password verifiers) and one
 * `pg_dump -Fc` per database. Dumps are staged next to the target first: a tar entry needs its size up front.
 */
export async function pgDump(docker: Docker, slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void) {
  const q = (sql: string) => pgExec(docker, slug, service, user, db, sql)
  const databases = (await q(databasesSql)).split('\n').filter(Boolean)
  const roles = await q(rolesDumpSql)
  const parts = `${abs(rel)}.parts`
  await rm(parts, { recursive: true, force: true })
  await mkdir(parts, { recursive: true, mode: 0o700 })
  try {
    const manifest: z.infer<typeof manifestSchema> = { format: 'chronos-pg-1', databases: [] }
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
    log(`roles: ${roles ? roles.split('\n').filter(l => l.startsWith('ALTER ROLE')).length : 0}\n`)

    const pack = tarStream.pack()
    const done = writeHashed(rel, Readable.from(pack)) // tar-stream streams are streamx, not Node streams
    done.catch(() => {}) // awaited below; an early failure (disk full) must not be an unhandled rejection meanwhile
    const add = (name: string, data: string) => new Promise<void>((resolve, reject) => pack.entry({ name }, data, e => e ? reject(e) : resolve()))
    await add('manifest.json', JSON.stringify(manifest))
    await add('roles.sql', roles ? `${roles}\n` : '')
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

async function readAll(s: AsyncIterable<unknown>) {
  const chunks: Buffer[] = []
  for await (const c of s) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString()
}

/**
 * Roles first (so owners exist), then each database: an existing one is restored in place with
 * `--clean --if-exists` (no DROP DATABASE: open connections don't block it), a missing one is created from the dump.
 * Owners are kept.
 */
export async function pgRestore(docker: Docker, slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void) {
  const fh = await open(abs(rel), 'r')
  const head = Buffer.alloc(5)
  await fh.read(head, 0, 5, 0).finally(() => fh.close())
  if (head.toString() === 'PGDMP') return legacyRestore(docker, slug, service, user, db, rel, log)

  const existing = new Set((await pgExec(docker, slug, service, user, db, 'SELECT datname FROM pg_database;')).split('\n'))
  const extract = tarStream.extract()
  const src = createReadStream(abs(rel))
  src.on('error', e => extract.destroy(e)) // pipe() doesn't forward read errors: the loop below would hang
  src.pipe(extract)
  let manifest: z.infer<typeof manifestSchema> | null = null
  for await (const entry of extract) {
    const name = entry.header.name
    if (name === 'manifest.json') {
      manifest = manifestSchema.parse(JSON.parse(await readAll(entry)))
      continue
    }
    if (!manifest) throw new Error('Backup has no manifest')
    if (name === 'roles.sql') {
      const sql = await readAll(entry)
      if (sql.trim()) {
        log('restoring roles\n')
        await pgExec(docker, slug, service, user, db, sql)
      }
      continue
    }
    const d = manifest.databases.find(x => x.file === name)
    if (!d) {
      entry.resume()
      continue
    }
    const inPlace = existing.has(d.name)
    log(inPlace ? `pg_restore --clean into ${d.name}\n` : `pg_restore --create ${d.name}\n`)
    const args = inPlace ? ['--clean', '--if-exists', '-d', dbArg(d.name)] : ['--create', '-d', dbArg(db)]
    const r = await execIn(docker, slug, service, ['pg_restore', '-U', user, ...args], { stdin: Readable.from(entry) })
    if (r.stderr) log(`${r.stderr}\n`)
    if (r.exitCode !== 0) {
      src.destroy()
      throw new Error(`pg_restore ${d.name} exited with ${r.exitCode}`)
    }
  }
}
