import { spawnSync } from 'node:child_process'
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PathDenied } from '../../server/node/driver'
import { ensureBindDirs } from '../../server/node/local/compose'

// Real temp dir: <base>/stacks/s is the stack dir, <base>/outside must never be created into.
const base = mkdtempSync(path.join(tmpdir(), 'chronos-binds-'))
const dir = path.join(base, 'stacks', 's')
const vol = path.join(dir, 'volumes')
const outside = path.join(base, 'outside')
const prevRoot = process.env.CHRONOS_DATA_ROOT
// Junctions work on Windows without admin rights; plain dir symlinks elsewhere.
const dirLink = (target: string, at: string) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')

beforeAll(() => {
  process.env.CHRONOS_DATA_ROOT = base
  mkdirSync(path.join(vol, 'data'), { recursive: true })
  mkdirSync(path.join(dir, 'staged'))
  mkdirSync(outside)
  writeFileSync(path.join(vol, 'data', 'server.properties'), 'x')
  dirLink(outside, path.join(vol, 'escape'))
  dirLink(path.join(dir, 'staged'), path.join(vol, 'data', 'staged-link'))
})
afterAll(() => {
  process.env.CHRONOS_DATA_ROOT = prevRoot
  rmSync(base, { recursive: true, force: true })
})

describe('ensureBindDirs never goes through symlinks', () => {
  it.each([
    ['a symlinked middle component', path.join(vol, 'escape', 'sub')],
    ['a symlinked final component', path.join(vol, 'escape')],
    ['a link to staged/ inside the stack dir', path.join(vol, 'data', 'staged-link')],
    ['a regular file as a middle component', path.join(vol, 'data', 'server.properties', 'sub')]
  ])('denies %s', async (_, src) => {
    await expect(ensureBindDirs('s', [src])).rejects.toBeInstanceOf(PathDenied)
    expect(existsSync(path.join(outside, 'sub'))).toBe(false)
  })

  it('names the source relative to the stack dir', async () => {
    await expect(ensureBindDirs('s', [path.join(vol, 'escape', 'sub')])).rejects.toThrow(/^volumes\/escape\/sub$/)
  })

  it('creates missing nested dirs', async () => {
    await ensureBindDirs('s', [path.join(vol, 'a', 'b', 'c')])
    expect(statSync(path.join(vol, 'a', 'b', 'c')).isDirectory()).toBe(true)
  })

  it('accepts plain existing dirs and a regular file as the final component (file bind)', async () => {
    await expect(ensureBindDirs('s', [vol, path.join(vol, 'data'), path.join(vol, 'data', 'server.properties')])).resolves.toBeUndefined()
  })

  it('skips sources outside the stack dir', async () => {
    await ensureBindDirs('s', [path.join(outside, 'new'), path.join(base, 'stacks', 'other', 'x')])
    expect(existsSync(path.join(outside, 'new'))).toBe(false)
    expect(existsSync(path.join(base, 'stacks', 'other'))).toBe(false)
  })

  // The panel runs as a non-root uid; root ignores permissions, so the check runs in a child as uid 1000.
  it.skipIf(process.platform !== 'linux' || process.getuid?.() !== 0)('a 0711 middle dir of another uid: search permission suffices; creating inside it is BindDenied', () => {
    const b = mkdtempSync(path.join(tmpdir(), 'chronos-perm-'))
    try {
      chmodSync(b, 0o755)
      const locked = path.join(b, 'stacks', 'p', 'volumes', 'locked')
      mkdirSync(path.join(locked, 'sub'), { recursive: true })
      for (const d of ['stacks', 'stacks/p', 'stacks/p/volumes']) chownSync(path.join(b, d), 1000, 1000)
      chownSync(locked, 4242, 4242)
      chmodSync(locked, 0o711)
      const compose = fileURLToPath(new URL('../../server/node/local/compose.ts', import.meta.url))
      const run = (src: string) => spawnSync('bun', ['-e', `import { ensureBindDirs } from ${JSON.stringify(compose)}
ensureBindDirs('p', [process.env.SRC]).then(() => console.log('ok'), e => console.log(e.constructor.name, e.code ?? e.message))`], {
        uid: 1000, gid: 1000, encoding: 'utf8', cwd: '/tmp',
        env: { PATH: process.env.PATH, HOME: '/tmp', CHRONOS_DATA_ROOT: b, SRC: src }
      }).stdout.trim()
      expect(run(path.join(locked, 'sub'))).toBe('ok')
      expect(run(path.join(locked, 'new'))).toBe('BindDenied volumes/locked/new')
    } finally {
      rmSync(b, { recursive: true, force: true })
    }
  })
})
