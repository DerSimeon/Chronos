import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import tarStream from 'tar-stream'
import { PathDenied } from '../../server/node/driver'
import { exactly, packFolder } from '../../server/node/local/pack'

const base = mkdtempSync(path.join(tmpdir(), 'chronos-pack-'))
const prevRoot = process.env.CHRONOS_DATA_ROOT
beforeAll(() => {
  process.env.CHRONOS_DATA_ROOT = base
  mkdirSync(path.join(base, 'outside'))
  writeFileSync(path.join(base, 'outside', 'secret'), 'secret')
})
afterAll(() => {
  process.env.CHRONOS_DATA_ROOT = prevRoot
  rmSync(base, { recursive: true, force: true })
})

const vol = (slug: string, rel = '') => path.join(base, 'stacks', slug, 'volumes', rel)
function put(p: string, content: string | Buffer = '') {
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, content)
}
const never = new AbortController().signal
const pack = (slug: string, rel: string, o: { max?: number, signal?: AbortSignal, area?: 'volumes' | 'staged' } = {}) => packFolder(slug, rel, o.area ?? 'volumes', o.max ?? 1e9, o.signal ?? never)

/** Every entry of the archive; fails on a broken tar. */
async function entries(p: ReturnType<typeof pack>) {
  const { size, stream, skipped } = await p
  const gz = await buffer(stream)
  expect(gz.length).toBe(size)
  const files: Record<string, Buffer | null> = {}
  const x = tarStream.extract()
  x.end(gunzipSync(gz))
  for await (const e of x) {
    const chunks: Buffer[] = []
    for await (const c of e) chunks.push(c as Buffer)
    files[e.header.name.replace(/\/$/, '')] = e.header.type === 'directory' ? null : Buffer.concat(chunks)
  }
  return { files, skipped }
}
/** Nothing with a name stays in the temp folder, whatever the outcome. */
const leftovers = () => readdirSync(path.join(base, 'backups', '.tmp'))

describe('packFolder', () => {
  it('packs a nested tree under the folder\'s own name, empty folders and files included', async () => {
    const big = Buffer.alloc(700 * 1024, 'ab')
    put(vol('t', 'data/world/region/r.0.0.mca'), big)
    put(vol('t', 'data/world/empty.txt'))
    mkdirSync(vol('t', 'data/world/none'))
    put(vol('t', 'data/other'), 'not in it')
    const { files, skipped } = await entries(pack('t', 'data/world'))
    expect(files).toEqual({ 'world': null, 'world/empty.txt': Buffer.alloc(0), 'world/none': null, 'world/region': null, 'world/region/r.0.0.mca': big })
    expect(skipped).toBe(0)
    expect(leftovers()).toEqual([])
  })

  it('the root is named after the stack; staged has its own tree', async () => {
    put(vol('r', 'a'), '1')
    put(path.join(base, 'stacks', 'r', 'staged', 'b'), '2')
    expect(Object.keys((await entries(pack('r', ''))).files)).toEqual(['r', 'r/a'])
    expect(Object.keys((await entries(pack('r', '', { area: 'staged' }))).files)).toEqual(['r', 'r/b'])
  })

  it('leaves out links, fifos and upload temps', async () => {
    put(vol('l', 'd/keep'), 'x')
    put(vol('l', 'd/.big.zip.chronos-upload-12345678'), 'half')
    symlinkSync(path.join(base, 'outside'), vol('l', 'd/dir'))
    symlinkSync(path.join(base, 'outside', 'secret'), vol('l', 'd/file'))
    if (process.platform !== 'win32') execFileSync('mkfifo', [vol('l', 'd/pipe')])
    const { files, skipped } = await entries(pack('l', 'd'))
    expect(Object.keys(files)).toEqual(['d', 'd/keep'])
    expect(skipped).toBe(process.platform === 'win32' ? 2 : 3)
  })

  it.each(['../outside', '/etc', 'link', 'link/sub'])('denies %s', async (rel) => {
    mkdirSync(vol('e'), { recursive: true })
    rmSync(vol('e', 'link'), { force: true })
    symlinkSync(path.join(base, 'outside'), vol('e', 'link'))
    await expect(pack('e', rel)).rejects.toBeInstanceOf(PathDenied)
  })

  it('a missing folder and a file are errors, not empty archives', async () => {
    put(vol('m', 'file'), 'x')
    await expect(pack('m', 'nope')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(pack('m', 'file')).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('an unreadable file fails the whole archive', async () => {
    put(vol('u', 'd/secret'), 'x')
    chmodSync(vol('u', 'd/secret'), 0)
    await expect(pack('u', 'd')).rejects.toMatchObject({ code: 'EACCES' })
    expect(leftovers()).toEqual([])
  })

  it.each([['shrank', 1000, 700 * 1024], ['grew', 700 * 1024, 1000]])('a file that %s after its header was written still gives exactly the announced bytes', async (_, now, announced) => {
    put(vol('x', 'live'), Buffer.alloc(now, 1))
    const fh = await open(vol('x', 'live'))
    const chunks: Buffer[] = []
    for await (const c of exactly(fh, announced, never)) chunks.push(c)
    await fh.close()
    const got = Buffer.concat(chunks)
    expect(got.length).toBe(announced)
    expect(got.equals(Buffer.concat([Buffer.alloc(Math.min(now, announced), 1), Buffer.alloc(Math.max(0, announced - now))]))).toBe(true)
  })

  it('a file changing while it is packed does not damage the entries after it', async () => {
    const file = vol('w', 'd/live')
    put(file, Buffer.alloc(32 * 1024 ** 2, 1))
    put(vol('w', 'd/zz-after'), 'intact')
    let grow = false
    const timer = setInterval(() => {
      grow = !grow
      if (grow) appendFileSync(file, Buffer.alloc(1024 ** 2, 1))
      else truncateSync(file, 1024)
    }, 1)
    const { files } = await entries(pack('w', 'd')).finally(() => clearInterval(timer))
    expect(files['d/zz-after']!.toString()).toBe('intact')
  })

  it('refuses more than maxBytes and leaves nothing behind', async () => {
    put(vol('c', 'd/a'), 'x'.repeat(600))
    put(vol('c', 'd/b'), 'x'.repeat(600))
    await expect(pack('c', 'd', { max: 1000 })).rejects.toMatchObject({ code: 'EFBIG' })
    expect(leftovers()).toEqual([])
  })

  it('stops at the deadline', async () => {
    put(vol('s', 'd/a'), Buffer.alloc(32 * 1024 ** 2))
    const c = new AbortController()
    const p = pack('s', 'd', { signal: c.signal })
    c.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(leftovers()).toEqual([])
  })
})
