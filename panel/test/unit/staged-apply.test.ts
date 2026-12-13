import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stagedApply, stagedCheck, stagedClear, stagedRemove } from '../../server/node/local/staged'
import { PathDenied } from '../../server/node/driver'

// Real temp dir: <base>/stacks/<slug>/{volumes,staged}; each case uses its own slug.
const base = mkdtempSync(path.join(tmpdir(), 'chronos-staged-'))
const prevRoot = process.env.CHRONOS_DATA_ROOT
beforeAll(() => {
  process.env.CHRONOS_DATA_ROOT = base
})
afterAll(() => {
  process.env.CHRONOS_DATA_ROOT = prevRoot
  rmSync(base, { recursive: true, force: true })
})

const vol = (slug: string, rel = '') => path.join(base, 'stacks', slug, 'volumes', rel)
const stg = (slug: string, rel = '') => path.join(base, 'stacks', slug, 'staged', rel)
function put(p: string, content = '') {
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, content)
}
const noLog = () => {}
const ok = { conflicts: [] }

describe('staged check + apply', () => {
  it('replaces an existing file, keeps its mode, consumes the staged file', async () => {
    put(vol('r', 'data/plugins/a-1.jar'), 'old')
    chmodSync(vol('r', 'data/plugins/a-1.jar'), 0o664)
    const mode = statSync(vol('r', 'data/plugins/a-1.jar')).mode & 0o777
    put(stg('r', 'data/plugins/a-1.jar'), 'new!')
    chmodSync(stg('r', 'data/plugins/a-1.jar'), 0o600)
    const plan = await stagedCheck('r')
    expect(plan).toEqual({ replace: [{ path: 'data/plugins/a-1.jar', size: 4 }], remove: [], conflicts: [] })
    const lines: string[] = []
    await stagedApply('r', plan, s => lines.push(s))
    expect(readFileSync(vol('r', 'data/plugins/a-1.jar'), 'utf8')).toBe('new!')
    expect(statSync(vol('r', 'data/plugins/a-1.jar')).mode & 0o777).toBe(mode)
    expect(existsSync(stg('r', 'data/plugins/a-1.jar'))).toBe(false)
    expect(lines).toEqual(['replace data/plugins/a-1.jar\n'])
  })

  it('creates a new file with its parent folders', async () => {
    mkdirSync(vol('n', 'data'), { recursive: true })
    put(stg('n', 'data/plugins/new/x.yml'), 'x: 1')
    const plan = await stagedCheck('n')
    expect(plan).toMatchObject({ replace: [{ path: 'data/plugins/new/x.yml', size: 4 }], ...ok })
    // check never creates anything in the live files
    expect(existsSync(vol('n', 'data/plugins'))).toBe(false)
    await stagedApply('n', plan, noLog)
    expect(readFileSync(vol('n', 'data/plugins/new/x.yml'), 'utf8')).toBe('x: 1')
  })

  it('deletes a target and its marker; a missing target is fine', async () => {
    put(vol('d', 'data/plugins/a-0.jar'), 'old')
    put(stg('d', 'data/plugins/a-0.jar.del'))
    put(stg('d', 'data/plugins/gone.jar.del'))
    const plan = await stagedCheck('d')
    expect(plan).toEqual({ replace: [], remove: ['data/plugins/a-0.jar', 'data/plugins/gone.jar'], conflicts: [] })
    const lines: string[] = []
    await stagedApply('d', plan, s => lines.push(s))
    expect(existsSync(vol('d', 'data/plugins/a-0.jar'))).toBe(false)
    expect(existsSync(stg('d', 'data/plugins/a-0.jar.del'))).toBe(false)
    expect(existsSync(stg('d', 'data/plugins/gone.jar.del'))).toBe(false)
    expect(lines).toEqual(['delete data/plugins/a-0.jar\n', 'delete data/plugins/gone.jar\n'])
  })

  it('a marker on a folder deletes it with everything inside; files staged below it land in a fresh folder', async () => {
    put(vol('f', 'data/world/level.dat'), 'lvl')
    put(vol('f', 'data/world/region/r.0.0.mca'), 'r')
    put(vol('f', 'data/keep.yml'), 'k')
    put(stg('f', 'data/world.del'))
    put(stg('f', 'data/world/level.dat'), 'new')
    const plan = await stagedCheck('f')
    expect(plan).toEqual({ replace: [{ path: 'data/world/level.dat', size: 3 }], remove: ['data/world'], conflicts: [] })
    const lines: string[] = []
    await stagedApply('f', plan, s => lines.push(s))
    expect(readdirSync(vol('f', 'data/world'))).toEqual(['level.dat'])
    expect(readFileSync(vol('f', 'data/world/level.dat'), 'utf8')).toBe('new')
    expect(readFileSync(vol('f', 'data/keep.yml'), 'utf8')).toBe('k')
    expect(lines).toEqual(['delete data/world\n', 'replace data/world/level.dat\n'])
    expect(existsSync(stg('f'))).toBe(true)
    expect(readdirSync(stg('f'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('a folder delete removes links inside it, never what they point to; a link as the folder is refused', async () => {
    put(vol('fl', 'outside/precious.txt'), 'keep')
    put(vol('fl', 'data/world/level.dat'), 'lvl')
    symlinkSync(vol('fl', 'outside'), vol('fl', 'data/world/escape'))
    put(stg('fl', 'data/world.del'))
    await stagedApply('fl', await stagedCheck('fl'), noLog)
    expect(existsSync(vol('fl', 'data/world'))).toBe(false)
    expect(readFileSync(vol('fl', 'outside/precious.txt'), 'utf8')).toBe('keep')
    symlinkSync(vol('fl', 'outside'), vol('fl', 'data/linked'))
    put(stg('fl', 'data/linked.del'))
    expect((await stagedCheck('fl')).conflicts).toEqual(['data/linked: is a link in the live files'])
  })

  it('refuses a staged file where the live files have a folder', async () => {
    mkdirSync(vol('p', 'data/plugins'), { recursive: true })
    put(stg('p', 'data/plugins'), 'not a folder')
    expect((await stagedCheck('p')).conflicts).toEqual(['data/plugins: is a folder in the live files'])
  })

  it('refuses a staged file below a live file', async () => {
    put(vol('q', 'data/plugins'), 'a file')
    put(stg('q', 'data/plugins/a.jar'), 'x')
    expect((await stagedCheck('q')).conflicts).toEqual(['data/plugins: is a file in the live files'])
  })

  it('reports planStaged conflicts (X and X.del) and a reserved .staged target', async () => {
    put(stg('x', 'a.jar'), 'x')
    put(stg('x', 'a.jar.del'))
    put(stg('x', '.staged/b.jar'), 'x')
    expect((await stagedCheck('x')).conflicts).toEqual(['a.jar: staged and marked for deletion', '.staged/b.jar: reserved name'])
  })

  it('refuses a symlink in staged', async () => {
    mkdirSync(vol('l'), { recursive: true })
    mkdirSync(stg('l'), { recursive: true })
    symlinkSync(vol('l'), stg('l', 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect((await stagedCheck('l')).conflicts).toEqual(['link: is not a regular file in staged'])
  })

  it('leaves upload temps and files staged after the check alone', async () => {
    put(vol('t', 'data/a.jar'), 'old')
    put(stg('t', 'data/a.jar'), 'new')
    put(stg('t', 'data/.b.jar.chronos-1-2'), 'partial')
    const plan = await stagedCheck('t')
    expect(plan).toEqual({ replace: [{ path: 'data/a.jar', size: 3 }], remove: [], conflicts: [] })
    put(stg('t', 'data/late.jar'), 'late')
    await stagedApply('t', plan, noLog)
    expect(readFileSync(vol('t', 'data/a.jar'), 'utf8')).toBe('new')
    expect(readFileSync(stg('t', 'data/.b.jar.chronos-1-2'), 'utf8')).toBe('partial')
    expect(readFileSync(stg('t', 'data/late.jar'), 'utf8')).toBe('late')
    expect(existsSync(vol('t', 'data/late.jar'))).toBe(false)
  })

  const rootless = process.platform === 'win32' || process.getuid?.() === 0
  it.skipIf(rootless)('refuses an unwritable target parent', async () => {
    put(vol('w', 'data/plugins/a.jar'), 'old')
    put(stg('w', 'data/plugins/a.jar'), 'new')
    chmodSync(vol('w', 'data/plugins'), 0o555)
    try {
      expect((await stagedCheck('w')).conflicts).toEqual(['data/plugins: not writable'])
    } finally {
      chmodSync(vol('w', 'data/plugins'), 0o755)
    }
  })

  it('missing or empty staged/ is an empty plan; apply removes emptied folders', async () => {
    const empty = { replace: [], remove: [], conflicts: [] }
    expect(await stagedCheck('m')).toEqual(empty)
    expect(existsSync(stg('m'))).toBe(false)
    await stagedApply('m', empty, noLog)
    mkdirSync(stg('e', 'data/plugins'), { recursive: true })
    expect(await stagedCheck('e')).toEqual(empty)

    put(stg('g', 'data/plugins/x.jar'), 'x')
    mkdirSync(stg('g', 'other/empty'), { recursive: true })
    await stagedApply('g', await stagedCheck('g'), noLog)
    expect(readdirSync(stg('g'))).toEqual([])
  })

  it('clear removes staged/', async () => {
    put(stg('c', 'data/x'), 'x')
    await stagedClear('c')
    expect(existsSync(stg('c'))).toBe(false)
    await stagedClear('c')
  })

  describe('remove one entry', () => {
    const cases: { name: string, staged: string[], path: string, left: string[] }[] = [
      { name: 'a file and its marker (the 409 case)', staged: ['data/x.jar', 'data/x.jar.del', 'data/y.jar'], path: 'data/x.jar', left: ['data/y.jar'] },
      { name: 'a folder with everything in it', staged: ['world/a', 'world/sub/b', 'keep'], path: 'world', left: ['keep'] },
      { name: 'only the .del marker', staged: ['data/gone.jar.del', 'keep'], path: 'data/gone.jar', left: ['keep'] },
      { name: 'the marker named directly', staged: ['data/gone.jar.del', 'keep'], path: 'data/gone.jar.del', left: ['keep'] }
    ]
    for (const [i, c] of cases.entries()) {
      it(c.name, async () => {
        const slug = `rm${i}`
        for (const p of c.staged) put(stg(slug, p))
        await stagedRemove(slug, c.path)
        expect((await stagedCheck(slug)).replace.map(r => r.path).concat((await stagedCheck(slug)).remove)).toEqual(c.left)
        // emptied folders go too
        expect(existsSync(stg(slug, 'data'))).toBe(c.left.some(p => p.startsWith('data/')))
      })
    }

    it('nothing staged at path is ENOENT', async () => {
      put(stg('rmn', 'data/x.jar'))
      await expect(stagedRemove('rmn', 'data/y.jar')).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stagedRemove('rmn', 'nope/deeper/y.jar')).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stagedRemove('rmmissing', 'x')).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('rejects traversal and the root', async () => {
      put(stg('rmt', 'x'))
      put(vol('rmt', 'live'))
      for (const p of ['../volumes/live', '../../rmt/volumes/live', '/etc/passwd', 'C:/x', '', '.', 'a/../../x']) {
        await expect(stagedRemove('rmt', p)).rejects.toBeInstanceOf(PathDenied)
      }
      expect(existsSync(vol('rmt', 'live'))).toBe(true)
      expect(existsSync(stg('rmt', 'x'))).toBe(true)
    })

    it.skipIf(process.platform === 'win32')('removes a staged link itself, never its target', async () => {
      put(vol('rml', 'live/keep'), 'k')
      mkdirSync(stg('rml'), { recursive: true })
      symlinkSync(vol('rml', 'live'), stg('rml', 'link'))
      await stagedRemove('rml', 'link')
      expect(existsSync(stg('rml', 'link'))).toBe(false)
      expect(readFileSync(vol('rml', 'live/keep'), 'utf8')).toBe('k')
    })
  })
})
