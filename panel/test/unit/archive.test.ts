import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { extractArchive } from '../../server/node/local/archive'
import { type E, tar, zip } from '../archive-fixtures'

// Real temp dir: <base>/stacks/s/volumes is the stack's files; <base>/outside must never be written to.
const base = mkdtempSync(path.join(tmpdir(), 'chronos-archive-'))
const vol = path.join(base, 'stacks', 's', 'volumes')
const outside = path.join(base, 'outside')
const prevRoot = process.env.CHRONOS_DATA_ROOT
beforeAll(() => (process.env.CHRONOS_DATA_ROOT = base))
afterAll(() => {
  process.env.CHRONOS_DATA_ROOT = prevRoot
  rmSync(base, { recursive: true, force: true })
})
beforeEach(() => {
  rmSync(vol, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
  mkdirSync(vol, { recursive: true })
  mkdirSync(outside)
})

const put = (name: string, b: Buffer) => writeFileSync(path.join(vol, name), b)
const read = (rel: string) => readFileSync(path.join(vol, rel), 'utf8')
const run = async (rel: string, dest = '', limits?: { maxBytes: number, maxEntries: number }) => {
  const lines: string[] = []
  const r = await extractArchive('s', rel, dest, 'volumes', s => lines.push(s), limits)
  return { ...r, log: lines.join('') }
}

const sample: E[] = [
  { name: 'world/', dir: true },
  { name: 'world/level.dat', data: 'level' },
  { name: 'plugins/a.yml', data: 'a: 1', stored: true },
  { name: 'empty.txt', data: '' }
]

describe.each([
  ['zip', () => zip(sample)],
  ['zip64', () => zip(sample, true)],
  ['tar', () => tar(sample)],
  ['tar.gz', () => gzipSync(tar(sample))]
])('extract %s', (_fmt, make) => {
  it('unpacks files and folders next to the archive, creating parents', async () => {
    put('pack', make())
    const r = await run('pack')
    expect(r).toMatchObject({ files: 3, skipped: 0, bytes: 9 })
    expect(read('world/level.dat')).toBe('level')
    expect(read('plugins/a.yml')).toBe('a: 1')
    expect(read('empty.txt')).toBe('')
  })

  it('into a subfolder (dest), replacing existing files', async () => {
    mkdirSync(path.join(vol, 'data', 'world'), { recursive: true })
    writeFileSync(path.join(vol, 'data', 'world', 'level.dat'), 'old')
    put('pack', make())
    await run('pack', 'data')
    expect(read('data/world/level.dat')).toBe('level')
    expect(readdirSync(path.join(vol, 'data', 'world')).filter(n => n.includes('chronos'))).toEqual([]) // no temp files left
  })
})

// Each row: entry name that must not be written anywhere (skipped), never outside volumes/.
const hostile: [string, E][] = [
  ['parent escape', { name: '../outside/evil.txt', data: 'x' }],
  ['absolute path', { name: '/etc/evil.txt', data: 'x' }],
  ['drive letter', { name: 'C:/evil.txt', data: 'x' }],
  ['escape after normalizing', { name: 'a/../../outside/evil.txt', data: 'x' }],
  ['symlink entry', { name: 'link', data: '../outside', link: true }],
  ['reserved .staged name', { name: '.staged/evil.txt', data: 'x' }]
]

describe.each([['zip', zip], ['tar', tar]])('%s: hostile entries are skipped', (_fmt, make) => {
  it.each(hostile)('%s', async (_case, e) => {
    put('bad', make([e, { name: 'ok.txt', data: 'ok' }]))
    const r = await run('bad')
    expect(r.skipped).toBe(1)
    expect(r.log).toContain('skip ')
    expect(read('ok.txt')).toBe('ok')
    expect(readdirSync(outside)).toEqual([])
    expect(existsSync(path.join(vol, 'link'))).toBe(false)
    expect(existsSync(path.join(vol, '.staged'))).toBe(false)
  })

  it('an entry under a symlinked folder on disk is skipped (the link is never followed)', async () => {
    symlinkSync(outside, path.join(vol, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    put('bad', make([{ name: 'escape/evil.txt', data: 'x' }]))
    expect((await run('bad')).skipped).toBe(1)
    expect(readdirSync(outside)).toEqual([])
  })

  it('a dest-relative name cannot leave dest', async () => {
    mkdirSync(path.join(vol, 'data'))
    put('bad', make([{ name: '../top.txt', data: 'x' }, { name: 'in.txt', data: 'y' }]))
    const r = await run('bad', 'data')
    expect(r.skipped).toBe(1)
    expect(existsSync(path.join(vol, 'top.txt'))).toBe(false)
    expect(read('data/in.txt')).toBe('y')
  })

  it('caps the unpacked bytes (counted, not trusted) and the entry count', async () => {
    put('big', make([{ name: 'a.txt', data: 'x'.repeat(100) }]))
    await expect(run('big', '', { maxBytes: 50, maxEntries: 10 })).rejects.toThrow(/more than 50 bytes/)
    expect(readdirSync(vol).filter(n => n !== 'big')).toEqual([]) // the half-written temp file is gone
    put('many', make([{ name: 'a', data: '' }, { name: 'b', data: '' }, { name: 'c', data: '' }]))
    await expect(run('many', '', { maxBytes: 1e6, maxEntries: 2 })).rejects.toThrow(/more than 2 entries/)
  })
})

describe('extract', () => {
  it('tar: ./ entry is fine, long names via pax, GNU-style ./ prefixes', async () => {
    const long = `${'d'.repeat(80)}/${'f'.repeat(80)}.txt`
    put('t.tar', tar([{ name: './', dir: true }, { name: './x/y.txt', data: 'y' }, { name: long, data: 'long' }]))
    const r = await run('t.tar')
    expect(r.skipped).toBe(0)
    expect(read('x/y.txt')).toBe('y')
    expect(read(long)).toBe('long')
  })

  it('refuses what is not an archive, and a damaged tar', async () => {
    put('notes.txt', Buffer.from('hello'))
    await expect(run('notes.txt')).rejects.toThrow(/Not a zip, tar or tar.gz/)
    const t = tar([{ name: 'a.txt', data: 'a' }])
    t[0] = 0x41 // checksum no longer matches
    put('bad.tar', gzipSync(t))
    await expect(run('bad.tar')).rejects.toThrow(/damaged/)
  })

  // File symlinks need admin rights on Windows; Linux CI covers it.
  it.skipIf(process.platform === 'win32')('the archive itself is read without following a link', async () => {
    writeFileSync(path.join(outside, 'secret.zip'), zip([{ name: 'a.txt', data: 'a' }]))
    symlinkSync(path.join(outside, 'secret.zip'), path.join(vol, 'pack.zip'))
    await expect(run('pack.zip')).rejects.toThrow()
    expect(existsSync(path.join(vol, 'a.txt'))).toBe(false)
  })
})
