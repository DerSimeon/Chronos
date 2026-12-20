import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import tarStream from 'tar-stream'
import type { FileArea } from '../driver'
import { isUploadTemp } from '../../utils/staged-rules'
import { backupRoot } from './backups'
import { type Dir, openAt, openDir, pathParts, rootOf, walk } from './files'

const CHUNK = 256 * 1024
/** Disk space a pack always leaves free: the backup folder usually shares the disk with the live data. */
const KEEP_FREE = 1024 ** 3
// A name that turned into a fifo after the lstat would block open() without this. Not defined on Windows.
const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)

/** Entries a live server removes while we walk are left out; every other error fails the whole archive. */
const orGone = <T>(p: Promise<T>) => p.catch((e: NodeJS.ErrnoException) => {
  if (e.code === 'ENOENT') return null
  throw e
})

/** Exactly `size` bytes of the file: the tar header is already written, so a shrunk file is zero-padded and growth is cut. */
export async function* exactly(fh: Awaited<ReturnType<typeof openAt>>, size: number, signal: AbortSignal) {
  for (let pos = 0; pos < size;) {
    signal.throwIfAborted()
    const buf = Buffer.alloc(Math.min(CHUNK, size - pos))
    const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
    const part = bytesRead ? buf.subarray(0, bytesRead) : buf
    pos += part.length
    yield part
  }
}

/**
 * Packs the folder `rel` into a tar.gz in a temp file and returns it opened for reading. The file has no name from
 * the start (unlinked right after open), so nothing is left behind whatever happens; destroying the stream frees it.
 * Links, fifos, sockets, devices and upload temps are left out (`skipped`). More than maxBytes of content: EFBIG.
 */
export async function packFolder(slug: string, rel: string, area: FileArea, maxBytes: number, signal: AbortSignal) {
  const parts = pathParts(rel)
  const root = await walk(rootOf(slug, area), parts, rel)
  try {
    const tmpDir = path.join(backupRoot(), '.tmp') // known to be writable, and where big files belong
    await mkdir(tmpDir, { recursive: true })
    const { bavail, bsize } = await statfs(tmpDir)
    const room = bavail * bsize - KEEP_FREE
    const tmp = path.join(tmpDir, `pack-${randomUUID()}`)
    const out = await open(tmp, 'wx+', 0o600)
    try {
      await rm(tmp)
      const pack = tarStream.pack()
      let bytes = 0
      let skipped = 0
      const visit = async (dir: Dir, prefix: string) => {
        for (const name of (await readdir(dir.self)).sort()) {
          signal.throwIfAborted()
          if (isUploadTemp(name)) continue
          const st = await orGone(lstat(dir.at(name)))
          if (!st) continue
          const entry = `${prefix}/${name}`
          if (st.isDirectory()) {
            const sub = await orGone(openDir(dir.at(name), entry))
            if (!sub) continue
            try {
              pack.entry({ name: entry, type: 'directory', mode: st.mode & 0o777, mtime: st.mtime })
              await visit(sub, entry)
            } finally {
              await sub.close()
            }
          } else if (st.isFile()) {
            const fh = await orGone(openAt(dir, name, READ))
            if (!fh) continue
            try {
              const now = await fh.stat()
              if (!now.isFile()) {
                skipped++
                continue
              }
              bytes += now.size
              if (bytes > maxBytes) throw Object.assign(new Error(`Folder larger than ${maxBytes} bytes`), { code: 'EFBIG' })
              if (bytes > room) throw Object.assign(new Error('Not enough free disk space to pack this folder'), { code: 'ENOSPC' })
              await pipeline(exactly(fh, now.size, signal), pack.entry({ name: entry, size: now.size, mode: now.mode & 0o777, mtime: now.mtime }))
            } finally {
              await fh.close()
            }
          } else {
            skipped++
          }
        }
      }
      const source = Readable.from(pack) // tar-stream streams are streamx, not Node streams
      let full: unknown
      // Plain writes: after a write stream on it, a read stream on the same handle never ends.
      const written = pipeline(source, createGzip({ level: 1 }), async (gz: AsyncIterable<Buffer>) => {
        try {
          for await (const c of gz) for (let off = 0; off < c.length;) off += (await out.write(c, off)).bytesWritten
        } catch (e) {
          full = e // the walk only sees its stream aborted
          throw e
        }
      })
      written.catch(() => pack.destroy()) // awaited below; a full disk must also end the walk
      try {
        const top = parts.at(-1) ?? slug
        pack.entry({ name: top, type: 'directory' })
        await visit(root, top)
        pack.finalize()
      } catch (e) {
        const cause = full ?? e
        source.destroy()
        await written.catch(() => {})
        throw cause
      }
      await written
      return { size: (await out.stat()).size, stream: out.createReadStream({ start: 0 }), skipped }
    } catch (e) {
      await out.close().catch(() => {})
      throw e
    }
  } finally {
    await root.close()
  }
}
