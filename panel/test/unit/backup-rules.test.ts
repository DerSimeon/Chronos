import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { allocation, budgetProblem, limitTargets, parseMemoryMb, resourceOptionsSchema, resourceOverride, resourceProblem, toPrune } from '../../server/utils/backup-rules'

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
