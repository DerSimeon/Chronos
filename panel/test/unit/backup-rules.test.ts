import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { allocation, backupPolicySchema, budgetProblem, filterPath, includeExcludes, keepsOffsite, limitPrune, limitRefusal, limitTargets, offsiteExpired, parseMemoryMb, resourceOptionsSchema, resourceOverride, resourceProblem, restartBackupDue, toPrune } from '../../server/utils/backup-rules'

const now = new Date('2026-12-10T12:00:00Z')
const day = 86_400_000
const b = (id: string, daysAgo: number, o: { pinned?: boolean, status?: string } = {}) =>
  ({ id, createdAt: new Date(now.getTime() - daysAgo * day), pinned: !!o.pinned, status: o.status ?? 'ok' })

describe('toPrune', () => {
  const set = [b('a', 0), b('b', 1), b('c', 2), b('d', 3), b('e', 10)]
  const ids = (x: { id: string }[]) => x.map(y => y.id).sort()
  it.each([
    ['no rule keeps all', {}, []],
    ['keepLast 3 leaves exactly 3', { keepLast: 3 }, ['d', 'e']],
    ['keepLast 0 removes all', { keepLast: 0 }, ['a', 'b', 'c', 'd', 'e']],
    ['keepDays 2.5', { keepDays: 2.5 }, ['d', 'e']],
    ['both: either rule removes', { keepLast: 4, keepDays: 5 }, ['e']]
  ] as const)('%s', (_n, r, out) => expect(ids(toPrune(set, r, now))).toEqual(out))
  it('pinned and unfinished backups are exempt and take no slot', () => {
    const s = [b('new', 0, { status: 'running' }), b('pin', 1, { pinned: true }), b('x', 2), b('y', 3), b('fail', 4, { status: 'failed' })]
    expect(ids(toPrune(s, { keepLast: 1 }, now))).toEqual(['y'])
  })
})

describe('parseMemoryMb', () => {
  it.each([['32G', 32768], ['1536M', 1536], ['2g', 2048], ['1.5G', 1536], ['4GiB', 4096], ['', null], ['lots', null], [undefined, null]])('%s', (s, out) =>
    expect(parseMemoryMb(s)).toBe(out))
})

describe('budgetProblem', () => {
  const L = (cpus: number | null, memoryMb: number | null) => ({ cpus, memoryMb })
  it.each([
    ['no budget, unlimited stack', L(null, null), L(null, null), [], null],
    ['fits', L(2, 4096), L(1.5, 2048), [L(0.5, 1024)], null],
    ['exactly full fits', L(2, null), L(1, null), [L(1, null)], null],
    ['second 1.5-CPU stack refused', L(2, null), L(1.5, null), [L(1.5, null)], 'Over the CPU budget: 1.5 in use by running stacks + 1.5 > 2.'],
    ['memory over', L(null, 4096), L(null, 3000), [L(null, 2000)], 'Over the memory budget: 2000 MiB in use by running stacks + 3000 MiB > 4096 MiB.'],
    ['limit required when budgeted', L(4, null), L(null, 512), [], 'The node has a CPU budget: set a CPU limit for this stack first (Resources).'],
    ['unlimited others count as 0', L(2, null), L(1, null), [L(null, null)], null]
  ] as const)('%s', (_n, budget, stack, others, out) => expect(budgetProblem(budget, stack, [...others])).toBe(out))
})

describe('limits', () => {
  const compose = 'services:\n  web:\n    image: nginx\n  worker:\n    image: alpine\n'
  it('targets the primary service, else all', () => {
    expect(limitTargets(compose, 'web')).toEqual(['web'])
    expect(limitTargets(compose, null)).toEqual(['web', 'worker'])
  })
  it('allocation multiplies by targets', () => expect(allocation({ cpus: 1.5, memoryMb: 512 }, 2)).toEqual({ cpus: 3, memoryMb: 1024 }))
  it('override sets deploy.resources.limits', () => {
    expect(parse(resourceOverride(['web'], { cpus: 1.5, memoryMb: 2048 }))).toEqual({ services: { web: { deploy: { resources: { limits: { cpus: '1.5', memory: '2048M' } } } } } })
    expect(parse(resourceOverride(['web'], { cpus: null, memoryMb: null }))).toEqual({ services: {} })
  })
  it('override carries the options, JVM_OPTS on the primary only', () => {
    const o = { memoryReservationMb: 512, swapMb: 1024, oomKillDisable: true, cpuShares: 512, restart: 'on-failure', stopSignal: 'SIGINT', stopGraceSeconds: 90, logMaxSizeMb: 10, logMaxFiles: 3, jvmOpts: '-XX:+UseG1GC' } as const
    const out = parse(resourceOverride(['web', 'worker'], { cpus: null, memoryMb: 2048 }, o, 'web')).services
    const common = {
      deploy: { resources: { limits: { memory: '2048M' }, reservations: { memory: '512M' } } },
      memswap_limit: '3072M', oom_kill_disable: true, cpu_shares: 512, restart: 'on-failure', stop_signal: 'SIGINT', stop_grace_period: '90s',
      logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } }
    }
    expect(out.web).toEqual({ ...common, environment: { JVM_OPTS: '-XX:+UseG1GC' } })
    expect(out.worker).toEqual(common)
  })
})

describe('resource options', () => {
  const L = (memoryMb: number | null) => ({ cpus: null, memoryMb })
  it.each([
    ['nothing set', L(null), {}, 'web', null],
    ['swap without limit', L(null), { swapMb: 0 }, 'web', 'Swap needs a memory limit.'],
    ['oom off without limit', L(null), { oomKillDisable: true }, 'web', 'Disabling the OOM killer needs a memory limit.'],
    ['oom off with limit', L(1024), { oomKillDisable: true }, 'web', null],
    ['reservation over limit', L(1024), { memoryReservationMb: 2048 }, 'web', 'Memory reservation must not exceed the memory limit.'],
    ['reservation without limit', L(null), { memoryReservationMb: 2048 }, 'web', null],
    ['jvm without primary', L(null), { jvmOpts: '-Xss1M' }, null, 'JVM flags need a primary service.']
  ] as const)('%s', (_n, l, o, primary, out) => expect(resourceProblem(l, o, primary)).toBe(out))

  it.each([
    ['unknown key', { privileged: true }],
    ['$ in JVM flags', { jvmOpts: '-Dx=${SECRET}' }],
    ['newline in JVM flags', { jvmOpts: '-Xmx1G\nfoo: bar' }],
    ['bad signal', { stopSignal: 'KILL; rm' }],
    ['bad restart', { restart: 'sometimes' }],
    ['shares too low', { cpuShares: 1 }]
  ])('rejects %s', (_n, o) => expect(resourceOptionsSchema.safeParse(o).success).toBe(false))
})

describe('resourceOverride extra ports', () => {
  const none = { cpus: null, memoryMb: null }
  it('maps host = container port on the primary, with CHRONOS_PORT_n in port order', () => {
    const out = parse(resourceOverride(['mc'], none, {}, 'mc', [{ port: 25600, protocol: 'udp' }, { port: 25570, protocol: 'tcp' }, { port: 25570, protocol: 'udp' }]))
    expect(out.services.mc).toEqual({
      ports: ['25570:25570/tcp', '25570:25570/udp', '25600:25600/udp'],
      environment: { CHRONOS_PORT_1: '25570', CHRONOS_PORT_2: '25570', CHRONOS_PORT_3: '25600' }
    })
  })
  it('keeps JVM_OPTS next to the port env', () => {
    const out = parse(resourceOverride(['mc'], none, { jvmOpts: '-Xss2m' }, 'mc', [{ port: 25570, protocol: 'tcp' }]))
    expect(out.services.mc.environment).toEqual({ JVM_OPTS: '-Xss2m', CHRONOS_PORT_1: '25570' })
  })
  it('needs a primary service', () => {
    expect(parse(resourceOverride(['a', 'b'], none, {}, null, [{ port: 1, protocol: 'tcp' }]))).toEqual({ services: {} })
  })
})

describe('backup limit', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n))
  const b = (n: number, o: { pinned?: boolean, kind?: string, status?: string } = {}) => ({ id: `b${n}`, kind: o.kind ?? 'files', status: o.status ?? 'ok', pinned: o.pinned ?? false, createdAt: day(n) })
  const policy = (o: object) => backupPolicySchema.parse(o)

  it('no limit: never refuses, never prunes', () => {
    const list = [1, 2, 3].map(n => b(n))
    expect(limitRefusal(list, policy({}), 'files')).toBeNull()
    expect(limitPrune(list, policy({}), 'files')).toEqual([])
  })
  it('delete_oldest: allows the next one, then removes the oldest unpinned beyond the limit', () => {
    const p = policy({ limits: { files: 2 } })
    const list = [b(1), b(2, { pinned: true }), b(3), b(4)]
    expect(limitRefusal(list, p, 'files')).toBeNull()
    expect(limitPrune(list, p, 'files').map(x => x.id)).toEqual(['b1']) // pinned b2 neither counts nor goes
  })
  it('counts per kind; running and failed backups do not count', () => {
    const p = policy({ limits: { files: 1, pg: 5 } })
    const list = [b(1), b(2, { kind: 'pg' }), b(3, { status: 'failed' }), b(4, { status: 'running' })]
    expect(limitPrune(list, p, 'files')).toEqual([])
    expect(limitRefusal(list, policy({ limits: { files: 1 }, rule: 'stop' }), 'files')).toMatch(/limit reached \(1 files/)
    expect(limitRefusal(list, policy({ limits: { pg: 1 }, rule: 'stop' }), 'files')).toBeNull()
  })
  it('stop: refuses at the limit and never prunes', () => {
    const p = policy({ limits: { pg: 2 }, rule: 'stop' })
    const list = [b(1, { kind: 'pg' }), b(2, { kind: 'pg' })]
    expect(limitRefusal(list, p, 'pg')).toMatch(/delete some or raise the limit/)
    expect(limitRefusal(list.slice(1), p, 'pg')).toBeNull()
    expect(limitPrune([...list, b(3, { kind: 'pg' })], p, 'pg')).toEqual([])
  })
  it('countPinned: pinned ones fill the limit; delete_oldest refuses when only pinned are left', () => {
    const p = policy({ limits: { files: 2 }, countPinned: true })
    expect(limitRefusal([b(1, { pinned: true }), b(2, { pinned: true })], p, 'files')).toMatch(/rest are pinned/)
    const list = [b(1, { pinned: true }), b(2), b(3)]
    expect(limitRefusal(list, p, 'files')).toBeNull()
    expect(limitPrune(list, p, 'files').map(x => x.id)).toEqual(['b2'])
  })
})

describe('restart backup due', () => {
  const now = new Date(Date.UTC(2026, 0, 10, 5))
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000)
  it.each([
    ['never made one', null, 24, true],
    ['0 h: every restart', ago(0), 0, true],
    ['younger', ago(12 * 60), 24, false],
    ['older', ago(25 * 60), 24, true],
    ['daily restart a little early', ago(24 * 60 - 2), 24, true],
    ['clearly too early', ago(24 * 60 - 30), 24, false]
  ])('%s', (_n, last, hours, due) => expect(restartBackupDue(last, hours, now)).toBe(due))
})

describe('off-site retention', () => {
  const now = new Date(Date.UTC(2026, 1, 1))
  const ago = (d: number) => new Date(now.getTime() - d * 86_400_000)
  const b = (o: object = {}) => ({ id: 'b', kind: 'files', status: 'ok', pinned: false, createdAt: ago(10), offsiteSnapshot: 'abc' as string | null, offsiteAt: ago(10) as Date | null, offsiteOnly: false, ...o })
  const p = (o: object) => backupPolicySchema.parse(o)
  it.each([
    ['copy inside the period', b(), { offsiteDays: 30 }, true, false],
    ['copy past the period', b(), { offsiteDays: 5 }, false, true],
    ['the period starts at the upload', b({ createdAt: ago(40) }), { offsiteDays: 30 }, true, false],
    ['no recorded copy', b({ offsiteSnapshot: null, offsiteAt: null }), { offsiteDays: 5 }, false, false],
    ['no setting', b(), {}, false, false],
    ['pinned, past the period', b({ pinned: true }), { offsiteDays: 5 }, false, false]
  ])('%s', (_n, backup, policy, keeps, expired) => {
    expect(keepsOffsite(backup, p(policy), now)).toBe(keeps)
    expect(offsiteExpired([backup], p(policy), now)).toEqual(expired ? [backup] : [])
  })
  it('off-site-only backups take no local slot and are not pruned again', () => {
    const list = [b({ id: 'old', offsiteOnly: true }), b({ id: 'new' })]
    expect(limitPrune(list, p({ limits: { files: 1 } }), 'files')).toEqual([])
    expect(limitRefusal(list, p({ limits: { files: 2 }, rule: 'stop' }), 'files')).toBeNull()
    expect(toPrune(list, { keepLast: 1, keepDays: 5 }, now).map(x => x.id)).toEqual(['new'])
  })
})

describe('backup filter', () => {
  it.each(['world', 'plugins/x', 'a b/c-d_e.f', 'world/'])('accepts %j', (p) => {
    expect(filterPath.safeParse(p).success).toBe(true)
  })
  it.each(['', '/etc', '../x', 'a/../b', 'a//b', './a', 'w*', 'a?b', '[a]', 'a\\b', 'a\nb'])('refuses %j', (p) => {
    expect(filterPath.safeParse(p).success).toBe(false)
  })
  it('include mode needs a path; defaults are exclude-nothing', () => {
    expect(backupPolicySchema.safeParse({ filter: { mode: 'include' } }).success).toBe(false)
    expect(backupPolicySchema.parse({})).toEqual({ limits: {}, rule: 'delete_oldest', countPinned: false, filter: { mode: 'exclude', paths: [] } })
  })

  // volumes/: world/{region,data,level.dat}, plugins/{a,b}, logs (file), link -> elsewhere
  const tree: Record<string, { name: string, dir: boolean }[]> = {
    '': [{ name: 'world', dir: true }, { name: 'plugins', dir: true }, { name: 'logs', dir: false }, { name: 'link', dir: false }],
    'world': [{ name: 'region', dir: true }, { name: 'data', dir: true }, { name: 'level.dat', dir: false }],
    'plugins': [{ name: 'a', dir: true }, { name: 'b', dir: true }]
  }
  const list = async (d: string) => {
    if (!tree[d]) throw new Error(`listed ${d}`)
    return tree[d]
  }
  it('include: excludes the siblings at every level', async () => {
    expect(await includeExcludes(['world/region', 'world/level.dat', 'plugins'], list)).toEqual({ exclude: ['world/data', 'logs', 'link'], missing: [] })
  })
  it('include: never descends into a link or a file; reports what is missing', async () => {
    expect(await includeExcludes(['link/x', 'logs/y', 'gone/z', 'world'], list)).toEqual({ exclude: ['plugins', 'logs', 'link'], missing: ['logs/y', 'link/x', 'gone/z'] })
  })
})
