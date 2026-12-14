import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type Docker from 'dockerode'
import type { BackupResult } from '../driver'
import { includeExcludes } from '../../utils/backup-rules'
import { dataRoot, stackDir } from './compose'
import { findContainer } from './containers'

export function backupRoot() {
  return path.resolve(process.env.CHRONOS_BACKUP_ROOT || path.join(dataRoot(), 'backups'))
}

/** <root>/<rel>, refusing anything that resolves outside the backup root. rel is panel-made (<slug>/<id>.ext). */
export function abs(rel: string) {
  const root = backupRoot()
  const p = path.resolve(root, rel)
  if (!p.startsWith(root + path.sep)) throw new Error('Backup path outside the backup root')
  return p
}

// Windows dev: Git's GNU tar reads "C:" as a remote host; System32's bsdtar takes the same flags we use.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'

/** Streams `source` into <root>/<rel> via a temp file, hashing on the way. The file appears only when complete. */
export async function writeHashed(rel: string, source: Readable): Promise<BackupResult> {
  const dest = abs(rel)
  await mkdir(path.dirname(dest), { recursive: true })
  const tmp = `${dest}.part`
  const hash = createHash('sha256')
  let size = 0
  const count = new Transform({
    transform(b: Buffer, _enc, cb) {
      hash.update(b)
      size += b.length
      cb(null, b)
    }
  })
  try {
    await pipeline(source, count, createWriteStream(tmp, { mode: 0o600 }))
    await rename(tmp, dest)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
  return { sizeBytes: size, sha256: hash.digest('hex') }
}

function runTar(args: string[], log: (s: string) => void) {
  const child = spawn(TAR, args, { windowsHide: true })
  let stderr = ''
  child.stderr.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-8192)
  })
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => {
      if (stderr.trim()) log(`${stderr.trim()}\n`)
      // GNU tar exits 1 when a file changed while it was read (a live server); the archive is still usable.
      if (code === 0 || code === 1) resolve()
      else reject(new Error(`tar exited with ${code}`))
    })
  })
  return { child, done }
}

/** A literal path as a tar --exclude pattern (GNU tar and bsdtar both take a backslash before a wildcard character). */
const tarLiteral = (p: string) => p.replace(/[\\*?[\]]/g, '\\$&')

/**
 * tar.gz of the stack's volumes/, minus `exclude` (paths relative to volumes/). With `include`, only those paths go
 * in: everything beside them is excluded too. tar walks the tree itself and stores links as links; the listing here
 * only decides names to leave out, so a link swapped in meanwhile can't pull outside files into the archive.
 * Returns the exclude list actually used (the restore carries those paths over from the live data).
 */
export async function backupFiles(slug: string, rel: string, exclude: string[], log: (s: string) => void, include?: string[]) {
  const src = path.join(stackDir(slug), 'volumes')
  await mkdir(src, { recursive: true })
  let all = exclude
  if (include) {
    const r = await includeExcludes(include, async dir => (await readdir(path.join(src, dir), { withFileTypes: true })).map(e => ({ name: e.name, dir: e.isDirectory() })))
    if (r.missing.length) log(`not found, skipped: ${r.missing.join(', ')}\n`)
    all = [...new Set([...exclude, ...r.exclude])]
  }
  const { child, done } = runTar(['-czf', '-', ...all.map(e => `--exclude=./${tarLiteral(e)}`), '-C', src, '.'], log)
  const [result] = await Promise.all([writeHashed(rel, child.stdout), done]).catch(async (e) => {
    await rm(abs(rel), { force: true })
    throw e
  })
  return { ...result, exclude: all }
}

/**
 * Whether every folder between `root` and `root/rel` is a real directory (no link anywhere on the way). With
 * `orMissing`, a folder that doesn't exist yet passes too (mkdir creates it).
 */
async function plainParents(root: string, rel: string, orMissing = false) {
  const parts = rel.split('/').slice(0, -1)
  for (let i = 1; i <= parts.length; i++) {
    const s = await lstat(path.join(root, ...parts.slice(0, i))).catch(() => null)
    if (!s) return orMissing
    if (!s.isDirectory()) return false
  }
  return true
}

/**
 * Replaces volumes/ with the archive's content: extract next to it, carry the excluded paths over
 * from the current data (they were never in the archive), swap, remove the old tree.
 */
export async function restoreFiles(slug: string, rel: string, keep: string[], log: (s: string) => void, rmAsRoot: (dir: string) => Promise<void>) {
  const dir = stackDir(slug)
  const live = path.join(dir, 'volumes')
  const fresh = path.join(dir, '.restore-new')
  const old = path.join(dir, '.restore-old')
  await rm(fresh, { recursive: true, force: true })
  await mkdir(fresh, { recursive: true })
  const { done } = runTar(['-xzf', abs(rel), '-C', fresh], log)
  await done
  await mkdir(live, { recursive: true })
  for (const k of keep) {
    const from = path.join(live, k)
    // The stack is stopped; a link on the way would move a file from elsewhere into volumes/.
    if (!(await plainParents(live, k)) || !(await plainParents(fresh, k, true))) {
      log(`not keeping ${k}: a folder on its path is a link or gone\n`)
      continue
    }
    if (!(await lstat(from).catch(() => null))) continue
    await mkdir(path.dirname(path.join(fresh, k)), { recursive: true })
    await rm(path.join(fresh, k), { recursive: true, force: true })
    await rename(from, path.join(fresh, k))
    log(`kept ${k} (not part of file backups)\n`)
  }
  await rm(old, { recursive: true, force: true })
  await rename(live, old)
  await rename(fresh, live)
  await rm(old, { recursive: true, force: true }).catch(async () => {
    await rmAsRoot(old)
    await rm(old, { recursive: true, force: true })
  })
}

/** Runs a command in the service's running container. stdin (optional) is piped in and closed; stdout goes to `stdout`. */
export async function execIn(docker: Docker, slug: string, service: string, cmd: string[], io: { stdin?: Readable, stdout?: PassThrough }) {
  const info = await findContainer(docker, slug, service)
  if (!info || info.State !== 'running') throw new Error(`Service ${service} is not running`)
  const exec = await docker.getContainer(info.Id).exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true, AttachStdin: !!io.stdin, Tty: false })
  const stream = await exec.start({ hijack: true, stdin: !!io.stdin })
  const out = io.stdout ?? new PassThrough().resume()
  let stderr = ''
  const err = new PassThrough()
  err.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-8192)
  })
  docker.modem.demuxStream(stream, out, err)
  // Half-close after the input: the process reads EOF on stdin. (On Bun, the panel's runtime; under Node the
  // output after EOF can get lost.)
  if (io.stdin) io.stdin.pipe(stream)
  await new Promise<void>((resolve, reject) => {
    stream.on('end', resolve)
    stream.on('close', resolve)
    stream.on('error', reject)
  })
  out.end()
  // Under Node the stream can end a moment before the process does (ExitCode still null).
  let state = await exec.inspect()
  for (let i = 0; state.Running && i < 50; i++) {
    await new Promise(r => setTimeout(r, 100))
    state = await exec.inspect()
  }
  return { exitCode: state.ExitCode ?? 1, stderr: stderr.trim() }
}

export async function readBackup(rel: string) {
  const p = abs(rel)
  const s = await stat(p)
  return { size: s.size, stream: createReadStream(p) }
}

/** sha256 hex of a backup file, to check it against what was recorded when it was written. */
export async function hashBackup(rel: string) {
  const hash = createHash('sha256')
  for await (const b of createReadStream(abs(rel))) hash.update(b as Buffer)
  return hash.digest('hex')
}

export async function removeBackup(rel: string) {
  await rm(abs(rel), { force: true })
}
