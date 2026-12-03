import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isInside } from '../../utils/compose-lint'
import { PathDenied, type FileEntry, type FileHandle } from '../driver'
import { stackDir } from './compose'

/**
 * Root of the file manager: the stack's volumes/ directory. Never the stack directory itself:
 * compose reads .env from there (interpolation after the linter ran) and compose.yml is linted.
 */
export function filesRoot(slug: string) {
  return path.join(stackDir(slug), 'volumes')
}

/**
 * Resolves a user path inside root, or throws PathDenied. Rejects absolute paths, drive letters, NUL,
 * `..` escapes, and symlinks (anywhere in the path) that resolve outside root.
 * followFinal=false checks only the parent, so a symlink itself can be listed, renamed or deleted.
 * ponytail: check-then-use, a container racing to swap a checked dir for a symlink can win; writes go
 * through rename (replaces links, never follows them) to narrow it. Openat/O_NOFOLLOW per component if needed.
 */
export async function pathGuard(root: string, rel: string, followFinal = true) {
  const p = rel.replace(/\\/g, '/')
  if (p.includes('\0') || path.posix.isAbsolute(p) || /^[a-z]:/i.test(p)) throw new PathDenied(rel)
  const target = path.resolve(root, p)
  if (!isInside(root, target)) throw new PathDenied(rel)

  const realRoot = await realpath(root)
  let probe = followFinal || target === path.resolve(root) ? target : path.dirname(target)
  for (;;) {
    try {
      if (!isInside(realRoot, await realpath(probe))) throw new PathDenied(rel)
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      // Missing (or dangling link): check the nearest existing ancestor instead.
      const st = await lstat(probe).catch(() => null)
      if (st?.isSymbolicLink()) throw new PathDenied(rel)
      probe = path.dirname(probe)
    }
  }
  return target
}

async function guard(slug: string, rel: string, followFinal = true) {
  const root = filesRoot(slug)
  await mkdir(root, { recursive: true })
  return pathGuard(root, rel, followFinal)
}

const MAX_ENTRIES = 5000

export async function listDir(slug: string, rel: string): Promise<FileEntry[]> {
  const dir = await guard(slug, rel)
  const names = (await readdir(dir)).slice(0, MAX_ENTRIES)
  const entries = await Promise.all(names.map(async (name) => {
    const st = await lstat(path.join(dir, name)).catch(() => null)
    if (!st) return null
    const type = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : 'file'
    return { name, type, size: st.size, modifiedAt: st.mtime.toISOString() } as FileEntry
  }))
  return entries.filter(e => e !== null).sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))
}

export async function readFile(slug: string, rel: string) {
  const file = await guard(slug, rel)
  const st = await lstat(file)
  if (!st.isFile()) throw Object.assign(new Error('Not a file'), { code: 'EISDIR' })
  return { size: st.size, stream: createReadStream(file) }
}

/** Streams into a temp file next to the target, then renames over it (atomic, never follows a link at the target). */
export async function writeFile(slug: string, rel: string, body: ReadableStream<Uint8Array>, maxBytes: number) {
  const file = await guard(slug, rel, false)
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.chronos-${process.pid}-${Date.now()}`)
  let bytes = 0
  const limited = Readable.fromWeb(body as never).on('data', (c: Buffer) => {
    bytes += c.length
    if (bytes > maxBytes) limited.destroy(Object.assign(new Error(`File larger than ${maxBytes} bytes`), { code: 'EFBIG' }))
  })
  try {
    await pipeline(limited, createWriteStream(tmp, { flags: 'wx' }))
    await rename(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
  return bytes
}

export async function makeDir(slug: string, rel: string) {
  await mkdir(await guard(slug, rel), { recursive: true })
}

export async function move(slug: string, from: string, to: string) {
  const src = await guard(slug, from, false)
  const dst = await guard(slug, to, false)
  if (src === filesRoot(slug) || dst === filesRoot(slug)) throw new PathDenied(from)
  await lstat(dst).then(() => {
    throw Object.assign(new Error('Target exists'), { code: 'EEXIST' })
  }, () => {})
  await rename(src, dst)
}

export async function remove(slug: string, rel: string) {
  const target = await guard(slug, rel, false)
  if (path.resolve(target) === path.resolve(filesRoot(slug))) throw new PathDenied(rel)
  await lstat(target) // 404 if missing
  await rm(target, { recursive: true })
}

/** One entry without following a final symlink. */
export async function statPath(slug: string, rel: string): Promise<FileEntry> {
  const p = await guard(slug, rel, false)
  const st = await lstat(p)
  const type = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : 'file'
  return { name: path.basename(p), type, size: st.size, modifiedAt: st.mtime.toISOString() }
}

/**
 * Random-access handle (SFTP). 'w' writes a temp file next to the target and renames it over the
 * target on close, like writeFile: readers never see half a file and a link at the target is replaced.
 */
export async function openFile(slug: string, rel: string, mode: 'r' | 'w', maxBytes: number): Promise<FileHandle> {
  if (mode === 'r') {
    const file = await guard(slug, rel)
    if (!(await lstat(file)).isFile()) throw Object.assign(new Error('Not a file'), { code: 'EISDIR' })
    const fh = await open(file, 'r')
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
  const file = await guard(slug, rel, false)
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.chronos-${process.pid}-${Date.now()}`)
  const fh = await open(tmp, 'wx')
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
      if (!commit) {
        await rm(tmp, { force: true })
        return 0
      }
      try {
        await rename(tmp, file)
      } catch (e) {
        await rm(tmp, { force: true })
        throw e
      }
      return size
    }
  }
}
