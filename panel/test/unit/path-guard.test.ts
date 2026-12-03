import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { PathDenied } from '../../server/node/driver'
import { pathGuard } from '../../server/node/local/files'

// Real temp dir: <base>/root is the files root, <base>/outside must never be reachable.
const base = mkdtempSync(path.join(tmpdir(), 'chronos-guard-'))
const root = path.join(base, 'root')
const outside = path.join(base, 'outside')
mkdirSync(path.join(root, 'data', 'world'), { recursive: true })
mkdirSync(outside)
writeFileSync(path.join(root, 'data', 'server.properties'), 'x')
writeFileSync(path.join(outside, 'secret'), 'x')
// Junctions work on Windows without admin rights; plain dir symlinks elsewhere.
const dirLink = (target: string, at: string) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
dirLink(outside, path.join(root, 'escape'))
dirLink(path.join(root, 'data', 'world'), path.join(root, 'inner'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('pathGuard', () => {
  it.each([
    ['', root],
    ['.', root],
    ['data/server.properties', path.join(root, 'data', 'server.properties')],
    ['data\\server.properties', path.join(root, 'data', 'server.properties')],
    ['data/../data/world', path.join(root, 'data', 'world')],
    ['data/new/file.txt', path.join(root, 'data', 'new', 'file.txt')],
    ['inner', path.join(root, 'inner')],
    ['inner/level.dat', path.join(root, 'inner', 'level.dat')]
  ])('allows %j', async (rel, expected) => {
    expect(path.resolve(await pathGuard(root, rel))).toBe(path.resolve(expected))
  })

  it.each([
    ['..'],
    ['../outside/secret'],
    ['data/../../outside'],
    ['/etc/passwd'],
    ['C:/Windows'],
    ['c:\\Windows'],
    ['\\\\server\\share'],
    ['data/\0x'],
    ['escape'],
    ['escape/secret'],
    ['escape/new-file'],
    ['escape/new/dir/file'],
    // A legal name, but isInside() reads a leading '..' as an escape: denied on the safe side.
    ['..foo']
  ])('denies %j', async (rel) => {
    await expect(pathGuard(root, rel)).rejects.toBeInstanceOf(PathDenied)
  })

  it('lets a hostile symlink itself be deleted or renamed (followFinal=false)', async () => {
    expect(await pathGuard(root, 'escape', false)).toBe(path.join(root, 'escape'))
    await expect(pathGuard(root, 'escape/secret', false)).rejects.toBeInstanceOf(PathDenied)
  })
})
