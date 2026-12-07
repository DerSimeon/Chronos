import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PathDenied } from '../../server/node/driver'
import { listDir, makeDir, move, openFile, pathParts, readFile, remove, statPath, writeFile } from '../../server/node/local/files'

// Real temp dir: <base>/stacks/s/volumes is the files root, <base>/outside must never be reachable.
const base = mkdtempSync(path.join(tmpdir(), 'chronos-guard-'))
const root = path.join(base, 'stacks', 's', 'volumes')
const staged = path.join(base, 'stacks', 's', 'staged')
const outside = path.join(base, 'outside')
const prevRoot = process.env.CHRONOS_DATA_ROOT
// Junctions work on Windows without admin rights; plain dir symlinks elsewhere.
const dirLink = (target: string, at: string) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')

beforeAll(() => {
  process.env.CHRONOS_DATA_ROOT = base
  mkdirSync(path.join(root, 'data', 'world'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(path.join(root, 'data', 'server.properties'), 'x')
  writeFileSync(path.join(root, 'data', 'world', 'level.dat'), 'lvl')
  writeFileSync(path.join(outside, 'secret'), 'secret')
  dirLink(outside, path.join(root, 'escape'))
  dirLink(path.join(root, 'data', 'world'), path.join(root, 'inner'))
  mkdirSync(path.join(staged, 'data'), { recursive: true })
  dirLink(outside, path.join(staged, 'escape'))
})
afterAll(() => {
  process.env.CHRONOS_DATA_ROOT = prevRoot
  rmSync(base, { recursive: true, force: true })
})

const body = (s: string) => new Response(s).body!
const denied = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(PathDenied)

describe('pathParts (lexical)', () => {
  it.each([
    ['', []],
    ['.', []],
    ['data/server.properties', ['data', 'server.properties']],
    ['data\\server.properties', ['data', 'server.properties']],
    ['data/../data/world', ['data', 'world']],
    ['./a//b/', ['a', 'b']]
  ])('allows %j', (rel, parts) => {
    expect(pathParts(rel)).toEqual(parts)
  })

  it.each([['..'], ['../outside/secret'], ['data/../../outside'], ['/etc/passwd'], ['C:/Windows'], ['c:\\Windows'], ['\\\\server\\share'], ['data/\0x'], ['..foo']])(
    'denies %j', (rel) => {
      expect(() => pathParts(rel)).toThrow(PathDenied)
    })
})

describe('file operations never follow symlinks', () => {
  it('reads, lists and writes plain paths', async () => {
    expect((await listDir('s', 'data')).map(e => e.name)).toEqual(['world', 'server.properties'])
    const { stream } = await readFile('s', 'data/world/level.dat')
    expect(await new Response(stream as never).text()).toBe('lvl')
    await writeFile('s', 'data/new/deep/file.txt', body('hi'), 100)
    expect(readFileSync(path.join(root, 'data', 'new', 'deep', 'file.txt'), 'utf8')).toBe('hi')
    await makeDir('s', 'data/made/here')
    expect((await statPath('s', 'data/made/here')).type).toBe('dir')
  })

  it.each([
    ['list through an outside link', () => listDir('s', 'escape')],
    ['read through an outside link', () => readFile('s', 'escape/secret')],
    ['write through an outside link', () => writeFile('s', 'escape/new-file', body('x'), 100)],
    ['mkdir through an outside link', () => makeDir('s', 'escape/new/dir')],
    ['write deep through an outside link', () => writeFile('s', 'escape/new/dir/file', body('x'), 100)],
    ['SFTP read through an outside link', () => openFile('s', 'escape/secret', 'r', 100)],
    ['SFTP write through an outside link', () => openFile('s', 'escape/x', 'w', 100)],
    ['move out through a link', () => move('s', 'data/server.properties', 'escape/stolen')],
    // Links inside root are not followed either: one rule, no realpath bookkeeping.
    ['list through an inside link', () => listDir('s', 'inner')],
    ['read through an inside link', () => readFile('s', 'inner/level.dat')]
  ])('denies: %s', async (_, op) => {
    await denied(op())
  })

  it('treats the root as no entry', async () => {
    await denied(remove('s', ''))
    await denied(move('s', '.', 'x'))
  })

  it('lets a hostile symlink itself be seen, renamed and deleted', async () => {
    expect((await listDir('s', '')).find(e => e.name === 'escape')?.type).toBe('symlink')
    expect((await statPath('s', 'escape')).type).toBe('symlink')
    await move('s', 'escape', 'escape2')
    await remove('s', 'escape2')
    expect(readFileSync(path.join(outside, 'secret'), 'utf8')).toBe('secret')
  })

  // Windows can't rename a file over a junction; production is Linux.
  it.skipIf(process.platform === 'win32')('replaces a symlink at the write target instead of following it', async () => {
    dirLink(outside, path.join(root, 'trap'))
    await writeFile('s', 'trap', body('mine'), 100)
    expect(readFileSync(path.join(root, 'trap'), 'utf8')).toBe('mine')
    expect(readFileSync(path.join(outside, 'secret'), 'utf8')).toBe('secret')
  })
})

describe('staged area', () => {
  it('writes and lists under staged/, not volumes/', async () => {
    await writeFile('s', 'data/plugins/a.jar', body('x'), 100, 'staged')
    expect(readFileSync(path.join(staged, 'data', 'plugins', 'a.jar'), 'utf8')).toBe('x')
    expect(() => readFileSync(path.join(root, 'data', 'plugins', 'a.jar'))).toThrow()
    expect((await listDir('s', '', 'staged')).map(e => e.name)).toContain('data')
    await denied(listDir('s', '../volumes', 'staged'))
  })

  it('refuses links inside staged/', async () => {
    await denied(listDir('s', 'escape', 'staged'))
    await denied(writeFile('s', 'escape/x', body('x'), 100, 'staged'))
    await denied(openFile('s', 'escape/x', 'w', 100, 'staged'))
  })

  it('reserves .staged in volumes/ for anything that creates or writes', async () => {
    await denied(makeDir('s', '.staged'))
    await denied(makeDir('s', '.staged/sub'))
    await denied(writeFile('s', '.staged/x', body('x'), 100))
    await denied(move('s', 'data/server.properties', '.staged/p'))
    await denied(openFile('s', '.staged/x', 'w', 100))
  })

  it('still lists a real volumes/.staged', async () => {
    mkdirSync(path.join(root, '.staged'))
    expect((await listDir('s', '')).map(e => e.name)).toContain('.staged')
    rmSync(path.join(root, '.staged'), { recursive: true })
  })
})
