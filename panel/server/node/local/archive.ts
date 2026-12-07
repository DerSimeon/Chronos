import { constants } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import tarStream from 'tar-stream'
import yauzl from 'yauzl'
import { PathDenied, type ExtractResult, type FileArea } from '../driver'
import { assertWritable, inParent, openAt, openRegular, pathParts, rootOf, tmpName, walk } from './files'

// ponytail: fixed caps; make them env settings if someone needs bigger archives.
export const EXTRACT_LIMITS = { maxBytes: 20 * 1024 ** 3, maxEntries: 100_000 }

const { O_WRONLY, O_CREAT, O_EXCL } = constants
const bad = (message: string) => Object.assign(new Error(message), { code: 'EBADARCHIVE' })

/**
 * Writes entries under `dest` (relative to the area root) through the same no-follow walk as uploads:
 * `..`, absolute paths, links (in the archive or on disk) and the reserved `.staged` name are skipped and logged.
 * The caps count bytes actually written, not what the archive claims.
 */
class Sink {
  result: ExtractResult = { files: 0, dirs: 0, bytes: 0, skipped: 0 }
  private entries = 0
  constructor(private slug: string, private area: FileArea, private dest: string, private limits: typeof EXTRACT_LIMITS, private log: (s: string) => void) {}

  skip(name: string, why: string) {
    this.result.skipped++
    this.log(`skip ${name} (${why})\n`)
  }

  /** Target parts for an entry name; 'self' for the target folder itself (`./`); null (skipped) when it is unsafe. */
  private target(name: string) {
    if (++this.entries > this.limits.maxEntries) throw bad(`Archive has more than ${this.limits.maxEntries} entries`)
    const rel = [this.dest, name.replace(/\\/g, '/')].filter(Boolean).join('/')
    try {
      const parts = pathParts(rel)
      const destParts = pathParts(this.dest)
      // A name that normalizes above dest (a/../../x) stays inside the root but leaves the target folder.
      if (destParts.some((p, i) => parts[i] !== p)) throw new PathDenied(rel)
      if (parts.length === destParts.length) return 'self' as const
      assertWritable(this.area, rel)
      return { rel, parts }
    } catch (e) {
      if (!(e instanceof PathDenied)) throw e
      this.skip(name, 'outside the target folder')
      return null
    }
  }

  async dir(name: string) {
    const t = this.target(name)
    if (!t || t === 'self') return
    try {
      await (await walk(rootOf(this.slug, this.area), t.parts, t.rel, true)).close()
      this.result.dirs++
    } catch (e) {
      if (!(e instanceof PathDenied)) throw e
      this.skip(name, 'goes through a link')
    }
  }

  async file(name: string, data: () => AsyncIterable<Buffer>) {
    const t = this.target(name)
    if (t === 'self') return this.skip(name, 'not a file name')
    if (!t) return
    const file = t.parts.pop()!
    let dir
    try {
      dir = await walk(rootOf(this.slug, this.area), t.parts, t.rel, true)
    } catch (e) {
      if (!(e instanceof PathDenied)) throw e
      return this.skip(name, 'goes through a link')
    }
    try {
      // Temp file + rename, like uploads: an existing file is replaced, a link at the name is replaced, never followed.
      const tmp = tmpName(file)
      const fh = await openAt(dir, tmp, O_WRONLY | O_CREAT | O_EXCL)
      try {
        for await (const chunk of data()) {
          this.result.bytes += chunk.length
          if (this.result.bytes > this.limits.maxBytes) throw bad(`Archive unpacks to more than ${this.limits.maxBytes} bytes`)
          for (let off = 0; off < chunk.length;) off += (await fh.write(chunk, off)).bytesWritten
        }
        await fh.close()
        await rename(dir.at(tmp), dir.at(file))
      } catch (e) {
        await fh.close().catch(() => {})
        await rm(dir.at(tmp), { force: true })
        throw e
      }
      this.result.files++
    } finally {
      await dir.close()
    }
  }
}

/** Library errors (bad headers, CRC, sizes) carry no errno code; ours and the filesystem's do. */
const asBad = (e: unknown) => {
  const err = e as NodeJS.ErrnoException
  return !err.code || err.code.startsWith('Z_') ? bad(`The archive is damaged or not supported: ${err.message}`) : err
}

/** Zip via yauzl: names are left undecoded so unsafe ones reach the Sink (and are skipped) instead of failing the whole zip. */
async function extractZip(fh: FileHandle, sink: Sink) {
  const zip = await new Promise<yauzl.ZipFile>((res, rej) =>
    yauzl.fromFd(fh.fd, { lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: true }, (e, z) => (e ? rej(asBad(e)) : res(z))))
  const next = () => new Promise<yauzl.Entry | null>((res, rej) => {
    const done = (v: yauzl.Entry | null, e?: Error) => {
      zip.off('entry', onEntry).off('end', onEnd).off('error', onError)
      if (e) rej(asBad(e))
      else res(v)
    }
    const onEntry = (en: yauzl.Entry) => done(en)
    const onEnd = () => done(null)
    const onError = (e: Error) => done(null, e)
    zip.on('entry', onEntry).on('end', onEnd).on('error', onError)
    zip.readEntry()
  })
  for (let entry = await next(); entry; entry = await next()) {
    const e = entry
    const name = (e.fileName as unknown as Buffer).toString(e.generalPurposeBitFlag & 0x800 ? 'utf8' : 'latin1')
    const isLink = e.versionMadeBy >> 8 === 3 && ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000
    if (name.endsWith('/') || name.endsWith('\\')) await sink.dir(name)
    else if (isLink) sink.skip(name, 'link')
    else if (e.isEncrypted()) sink.skip(name, 'encrypted')
    else if (e.compressionMethod !== 0 && e.compressionMethod !== 8) sink.skip(name, `compression method ${e.compressionMethod}`)
    else {
      await sink.file(name, async function* () {
        const s = await new Promise<Readable>((res, rej) => zip.openReadStream(e, (err, st) => (err ? rej(asBad(err)) : res(st))))
        try {
          yield* s
        } catch (err) {
          throw asBad(err)
        }
      })
    }
  }
}

/** Tar (plain or gzip) via tar-stream; pax and GNU long names are resolved by the library. */
async function extractTar(src: Readable, sink: Sink) {
  const ex = tarStream.extract()
  src.on('error', e => ex.destroy(e))
  src.pipe(ex)
  try {
    for await (const entry of ex) {
      const { name, type } = entry.header
      if (type === 'file' || type === 'contiguous-file') await sink.file(name, () => entry as unknown as AsyncIterable<Buffer>) // a streamx Readable
      else if (type === 'directory') await sink.dir(name)
      else sink.skip(name, type === 'symlink' || type === 'link' ? 'link' : 'special file')
      entry.resume() // drain what the Sink did not read (skipped entries)
    }
  } catch (e) {
    throw asBad(e)
  }
}

/** Unpacks the zip, tar or tar.gz at `rel` into the folder `dest` of the same area (format by content, not name). */
export async function extractArchive(slug: string, rel: string, dest: string, area: FileArea, log: (s: string) => void, limits = EXTRACT_LIMITS): Promise<ExtractResult> {
  const { fh } = await inParent(slug, rel, openRegular, false, area)
  try {
    const head = Buffer.alloc(512)
    const { bytesRead } = await fh.read(head, 0, 512, 0)
    const sink = new Sink(slug, area, dest, limits, log)
    const sig = bytesRead >= 4 ? head.readUInt32LE(0) : 0
    if (sig === 0x04034B50 || sig === 0x06054B50) await extractZip(fh, sink)
    else {
      const gz = head[0] === 0x1F && head[1] === 0x8B
      if (!gz && head.toString('latin1', 257, 262) !== 'ustar') throw bad('Not a zip, tar or tar.gz archive')
      let src: Readable = fh.createReadStream({ start: 0, autoClose: false })
      if (gz) {
        const gunzip = createGunzip()
        src.on('error', err => gunzip.destroy(err))
        src = src.pipe(gunzip)
      }
      await extractTar(src, sink)
    }
    return sink.result
  } finally {
    await fh.close()
  }
}
