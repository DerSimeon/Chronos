import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { PathDenied, type FileArea, type FileEntry, type FileHandle } from '../driver'
import { stackDir } from './compose'

/**
 * Root of the file manager: the stack's volumes/ directory. Never the stack directory itself:
 * compose reads .env from there (interpolation after the linter ran) and compose.yml is linted.
 */
export function filesRoot(slug: string) {
  return path.join(stackDir(slug), 'volumes')
}

/** Root of the staged area: files waiting to be applied onto volumes/. A sibling of volumes/, never inside it. */
export function stagedRoot(slug: string) {
  return path.join(stackDir(slug), 'staged')
}

/** Reserved top-level name in volumes/ (SFTP shows the staged area there), so nothing real can be created under it. */
export const STAGED_DIR = '.staged'

export const rootOf = (slug: string, area: FileArea) => (area === 'staged' ? stagedRoot(slug) : filesRoot(slug))

/** Creating or writing a path under volumes/.staged would collide with the SFTP view of the staged area. */
export function assertWritable(area: FileArea, rel: string) {
  if (area === 'volumes' && pathParts(rel)[0] === STAGED_DIR) throw new PathDenied(rel)
}

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_TRUNC } = constants
// Not defined on Windows; the fallback below checks with lstat instead.
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0
const O_DIRECTORY = constants.O_DIRECTORY ?? 0
// Linux (x86_64, arm64): an fd that only names the directory; needs search (x), not read permission. Node doesn't export it.
const O_PATH = process.platform === 'linux' ? 0o10000000 : 0
/**
 * Linux: /proc/self/fd/<fd> is the open directory itself, so `${PROC}/<fd>/<name>` resolves <name>
 * relative to that directory, like openat(2). Node has no openat; this gives the same guarantee.
 */
const PROC = process.platform === 'linux' ? '/proc/self/fd' : null

/**
 * Lexical check of a user path: relative, no NUL, no drive letter, no `..` escape. Returns its components.
 * A leading `..foo` is a legal name but denied on the safe side.
 */
export function pathParts(rel: string): string[] {
  const p = rel.replace(/\\/g, '/')
  if (p.includes('\0') || path.posix.isAbsolute(p) || /^[a-z]:/i.test(p)) throw new PathDenied(rel)
  const norm = path.posix.normalize(p)
  if (norm.startsWith('..')) throw new PathDenied(rel)
  return norm.split('/').filter(s => s && s !== '.')
}

export interface Dir {
  /** Path that names the directory itself. */
  self: string
  /** Path that names <name> inside the directory (never re-resolves the directory's own path). */
  at: (name: string) => string
  close: () => Promise<void>
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code

/**
 * Opens a directory without following a symlink at `p`; a symlink there is PathDenied.
 * pathOnly: the fd is only used to reach names inside (`at`), never to list it (O_PATH, search permission suffices).
 */
export async function openDir(p: string, rel: string, pathOnly = false): Promise<Dir> {
  if (!PROC) {
    // ponytail: dev fallback (Windows), check-then-use; production runs on Linux and takes the branch below.
    const st = await lstat(p)
    if (st.isSymbolicLink()) throw new PathDenied(rel)
    if (!st.isDirectory()) throw Object.assign(new Error('Not a directory'), { code: 'ENOTDIR' })
    return { self: p, at: n => path.join(p, n), close: async () => {} }
  }
  try {
    const fh = await open(p, (pathOnly ? O_PATH : O_RDONLY) | O_DIRECTORY | O_NOFOLLOW)
    const self = `${PROC}/${fh.fd}`
    return { self, at: n => `${self}/${n}`, close: () => fh.close() }
  } catch (e) {
    if (code(e) === 'ELOOP' || (code(e) === 'ENOTDIR' && (await lstat(p)).isSymbolicLink())) throw new PathDenied(rel)
    throw e
  }
}

/**
 * Walks `parts` from root one directory at a time, each step relative to the last (create: mkdir missing ones).
 * pathOnly: every directory, the returned one included, is opened with O_PATH (see openDir); don't readdir the result.
 */
export async function walk(root: string, parts: string[], rel: string, create = false, pathOnly = false): Promise<Dir> {
  await mkdir(root, { recursive: true })
  let dir = await openDir(root, rel, pathOnly)
  try {
    for (const part of parts) {
      if (create) {
        await mkdir(dir.at(part)).catch((e) => {
          if (code(e) !== 'EEXIST') throw e
        })
      }
      const next = await openDir(dir.at(part), rel, pathOnly)
      await dir.close()
      dir = next
    }
    return dir
  } catch (e) {
    await dir.close()
    throw e
  }
}

/** Runs fn on the directory `rel` names. */
async function inDir<T>(slug: string, rel: string, fn: (dir: Dir) => Promise<T>, create = false, area: FileArea = 'volumes') {
  const dir = await walk(rootOf(slug, area), pathParts(rel), rel, create)
  try {
    return await fn(dir)
  } finally {
    await dir.close()
  }
}

/** Runs fn on the parent of `rel` and its last component. The root itself is not an entry. */
export async function inParent<T>(slug: string, rel: string, fn: (dir: Dir, name: string) => Promise<T>, create = false, area: FileArea = 'volumes') {
  const parts = pathParts(rel)
  const name = parts.pop()
  if (!name) throw new PathDenied(rel)
  const dir = await walk(rootOf(slug, area), parts, rel, create)
  try {
    return await fn(dir, name)
  } finally {
    await dir.close()
  }
}

/** Opens a file in dir without following a symlink at its name. */
export async function openAt(dir: Dir, name: string, flags: number) {
  if (!PROC && (await lstat(dir.at(name)).catch(() => null))?.isSymbolicLink()) throw new PathDenied(name)
  try {
    return await open(dir.at(name), flags | O_NOFOLLOW)
  } catch (e) {
    if (code(e) === 'ELOOP') throw new PathDenied(name)
    throw e
  }
}

export const tmpName = (name: string) => `.${name}.chronos-${process.pid}-${Date.now()}`
const MAX_ENTRIES = 5000

export async function listDir(slug: string, rel: string, area: FileArea = 'volumes'): Promise<FileEntry[]> {
  return inDir(slug, rel, async (dir) => {
    const names = (await readdir(dir.self)).slice(0, MAX_ENTRIES)
    const entries = await Promise.all(names.map(async (name) => {
      const st = await lstat(dir.at(name)).catch(() => null)
      if (!st) return null
      const type = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : 'file'
      return { name, type, size: st.size, modifiedAt: st.mtime.toISOString() } as FileEntry
    }))
    return entries.filter(e => e !== null).sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))
  }, false, area)
}

export async function openRegular(dir: Dir, name: string) {
  const fh = await openAt(dir, name, O_RDONLY)
  const st = await fh.stat()
  if (!st.isFile()) {
    await fh.close()
    throw Object.assign(new Error('Not a file'), { code: 'EISDIR' })
  }
  return { fh, size: st.size }
}

export async function readFile(slug: string, rel: string, area: FileArea = 'volumes') {
  const { fh, size } = await inParent(slug, rel, openRegular, false, area)
  return { size, stream: fh.createReadStream() }
}

/** Streams into a temp file next to the target, then renames over it (atomic; a link at the target is replaced, never followed). */
export async function writeFile(slug: string, rel: string, body: ReadableStream<Uint8Array>, maxBytes: number, area: FileArea = 'volumes') {
  assertWritable(area, rel)
  return inParent(slug, rel, async (dir, name) => {
    const tmp = tmpName(name)
    const fh = await openAt(dir, tmp, O_WRONLY | O_CREAT | O_EXCL)
    let bytes = 0
    // Created after the await above: a 'data' listener starts the flow, chunks before pipeline() would be lost.
    const limited = Readable.fromWeb(body as never).on('data', (c: Buffer) => {
      bytes += c.length
      if (bytes > maxBytes) limited.destroy(Object.assign(new Error(`File larger than ${maxBytes} bytes`), { code: 'EFBIG' }))
    })
    try {
      await pipeline(limited, fh.createWriteStream())
      await rename(dir.at(tmp), dir.at(name))
    } catch (e) {
      await rm(dir.at(tmp), { force: true })
      throw e
    }
    return bytes
  }, true, area)
}

/**
 * One piece of a chunked upload (the web UI behind a proxy with a body limit): appended to `.<name>.chronos-upload-<id>`
 * next to the target; the last piece renames it over the target. `offset` must equal what is already there (else
 * EOFFSET with the current size, so the client can resume); offset 0 starts over.
 */
export async function writeChunk(slug: string, rel: string, id: string, offset: number, body: ReadableStream<Uint8Array>, last: boolean, maxBytes: number, area: FileArea = 'volumes') {
  assertWritable(area, rel)
  if (!/^[\w-]{8,64}$/.test(id)) throw Object.assign(new Error('Bad upload id'), { code: 'EINVAL' })
  return inParent(slug, rel, async (dir, name) => {
    const tmp = `.${name}.chronos-upload-${id}`
    // ponytail: an abandoned upload leaves its hidden temp file; staged apply skips it. Sweep old ones if they pile up.
    const fh = await openAt(dir, tmp, offset === 0 ? O_WRONLY | O_CREAT | O_TRUNC : O_WRONLY)
    let bytes = 0
    try {
      const have = (await fh.stat()).size
      if (have !== offset) throw Object.assign(new Error(`Upload has ${have} bytes, not ${offset}`), { code: 'EOFFSET', size: have })
      for await (const c of Readable.fromWeb(body as never) as AsyncIterable<Buffer>) {
        if (offset + bytes + c.length > maxBytes) throw Object.assign(new Error(`File larger than ${maxBytes} bytes`), { code: 'EFBIG' })
        for (let off = 0; off < c.length;) off += (await fh.write(c, off, c.length - off, offset + bytes + off)).bytesWritten
        bytes += c.length
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EFBIG') await rm(dir.at(tmp), { force: true })
      throw e
    } finally {
      await fh.close()
    }
    if (last) await rename(dir.at(tmp), dir.at(name))
    return offset + bytes
  }, true, area)
}

export async function makeDir(slug: string, rel: string, area: FileArea = 'volumes') {
  assertWritable(area, rel)
  await inDir(slug, rel, async () => {}, true, area)
}

export async function move(slug: string, from: string, to: string, area: FileArea = 'volumes') {
  assertWritable(area, to)
  await inParent(slug, from, (src, srcName) => inParent(slug, to, async (dst, dstName) => {
    await lstat(dst.at(dstName)).then(() => {
      throw Object.assign(new Error('Target exists'), { code: 'EEXIST' })
    }, () => {})
    await rename(src.at(srcName), dst.at(dstName))
  }, false, area), false, area)
}

export async function remove(slug: string, rel: string, area: FileArea = 'volumes') {
  await inParent(slug, rel, async (dir, name) => {
    await lstat(dir.at(name)) // 404 if missing
    // ponytail: rm's own recursion walks by path below this point; a container swapping a subdirectory for a
    // symlink mid-delete could redirect it. rm never follows links it sees, so the window is that swap only.
    await rm(dir.at(name), { recursive: true })
  }, false, area)
}

/** One entry without following a final symlink. */
export async function statPath(slug: string, rel: string, area: FileArea = 'volumes'): Promise<FileEntry> {
  return inParent(slug, rel, async (dir, name) => {
    const st = await lstat(dir.at(name))
    const type = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : 'file'
    return { name, type, size: st.size, modifiedAt: st.mtime.toISOString() }
  }, false, area)
}

/**
 * Random-access handle (SFTP). 'w' writes a temp file next to the target and renames it over the
 * target on close, like writeFile: readers never see half a file and a link at the target is replaced.
 */
export async function openFile(slug: string, rel: string, mode: 'r' | 'w', maxBytes: number, area: FileArea = 'volumes'): Promise<FileHandle> {
  if (mode === 'r') {
    const { fh } = await inParent(slug, rel, openRegular, false, area)
    return {
      async read(pos, len) {
        const buf = Buffer.alloc(len)
        const { bytesRead } = await fh.read(buf, 0, len, pos)
        return buf.subarray(0, bytesRead)
      },
      write: () => Promise.reject(Object.assign(new Error('Read-only handle'), { code: 'EBADF' })),
      async close() {
        await fh.close()
        return 0
      }
    }
  }
  assertWritable(area, rel)
  // Keep the parent open until close, so the final rename lands in the directory that was checked.
  const parts = pathParts(rel)
  const name = parts.pop()
  if (!name) throw new PathDenied(rel)
  const dir = await walk(rootOf(slug, area), parts, rel)
  const tmp = tmpName(name)
  const fh = await openAt(dir, tmp, O_WRONLY | O_CREAT | O_EXCL).catch(async (e) => {
    await dir.close()
    throw e
  })
  let size = 0
  return {
    read: () => Promise.reject(Object.assign(new Error('Write-only handle'), { code: 'EBADF' })),
    async write(pos, data) {
      if (pos + data.length > maxBytes) throw Object.assign(new Error(`File larger than ${maxBytes} bytes`), { code: 'EFBIG' })
      await fh.write(data, 0, data.length, pos)
      size = Math.max(size, pos + data.length)
    },
    async close(commit = true) {
      await fh.close()
      try {
        if (!commit) {
          await rm(dir.at(tmp), { force: true })
          return 0
        }
        await rename(dir.at(tmp), dir.at(name)).catch(async (e) => {
          await rm(dir.at(tmp), { force: true })
          throw e
        })
        return size
      } finally {
        await dir.close()
      }
    }
  }
}
