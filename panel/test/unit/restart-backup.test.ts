import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as rules from '../../server/utils/backup-rules'
import type { StagedPlan } from '../../server/utils/staged-rules'

// The real startWithStaged, backups and job lock on a mocked driver and an in-memory backup table; `calls` records the order.
type Row = Record<string, unknown> & { id: string, stackId: string, kind: string, status: string, path: string, createdAt: Date, pinned: boolean, offsiteOnly: boolean, offsiteSnapshot: string | null, offsiteAt: Date | null, restart: boolean }
let calls: string[] = []
let rows: Row[] = []
let plan: StagedPlan
let filesError: Error | null = null
let pgError: Error | null = null
let startExit = 0
let forgetOk = true
let log = ''
const audits: { action: string, result?: string, resourceId?: string, detail?: Record<string, unknown> }[] = []
const jobs: { stackId: string, action: string, status?: string }[] = []
const DAY = 86_400_000

const node = {
  composeConfig: async () => ({ ok: true as const, config: { services: {} } }),
  stackDir: () => '/s',
  projectContainers: async () => [],
  ensureBindDirs: async () => {},
  compose: async (p: { slug: string }, args: string[]) => {
    calls.push(`${p.slug} ${args.join(' ')}`)
    return { exitCode: args[0] === 'start' ? startExit : 0, output: '' }
  },
  sendInput: async () => {
    calls.push('console hook')
  },
  staged: {
    check: async () => plan,
    apply: async () => {
      calls.push('apply')
    }
  },
  backups: {
    files: async (slug: string) => {
      calls.push(`files ${slug}`)
      if (filesError) throw filesError
      return { sizeBytes: 1, sha256: 'a'.repeat(64), exclude: [] }
    },
    pgDump: async (slug: string) => {
      calls.push(`pg ${slug}`)
      if (pgError) throw pgError
      return { sizeBytes: 1, sha256: 'b'.repeat(64) }
    },
    remove: async (p: string) => {
      calls.push(`rm ${p}`)
    }
  },
  offsite: {
    push: async (_r: unknown, p: string) => {
      calls.push(`push ${p.split('/')[0]}`)
      return 'c'.repeat(64)
    },
    forget: async (_r: unknown, ids: string[]) => {
      calls.push(`forget ${ids.join(',')}`)
      if (!forgetOk) throw new Error('offline')
    }
  }
}
const row = (o: Partial<Row> & { id: string }): Row => ({ stackId: 'game', kind: 'files', status: 'ok', path: `game/${o.id}`, createdAt: new Date(), pinned: false, offsiteOnly: false, offsiteSnapshot: null, offsiteAt: null, restart: false, ...o })
const matches = (r: Row, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => r[k] === v)
const pgStack = { id: 'db', slug: 'db', name: 'DB', nodeId: 'local', compose: '', templateSlug: 'postgres', primaryService: 'db', backupPolicy: {}, vars: [] }
const prisma = {
  backup: {
    create: async ({ data }: { data: Partial<Row> & { id: string } }) => {
      const r = row({ status: 'running', ...data })
      rows.push(r)
      return r
    },
    update: async ({ where, data }: { where: { id: string }, data: Partial<Row> }) => Object.assign(rows.find(r => r.id === where.id)!, data),
    delete: async ({ where }: { where: { id: string } }) => {
      rows = rows.filter(r => r.id !== where.id)
    },
    updateMany: async ({ where, data }: { where: { id: { in: string[] } }, data: object }) => rows.filter(r => where.id.in.includes(r.id)).forEach(r => Object.assign(r, data)),
    findMany: async ({ where }: { where: Record<string, unknown> }) => rows.filter(r => matches(r, where)),
    findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.filter(r => matches(r, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
  },
  stack: { findUnique: async ({ where }: { where: { id: string } }) => where.id === PG ? { ...pgStack, id: PG } : null },
  jobRun: {
    create: async ({ data }: { data: { stackId: string, action: string } }) => {
      const j = { id: `run-${jobs.length}`, ...data }
      jobs.push(j)
      return j
    },
    findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id, stack: game({}) })),
    update: async ({ where, data }: { where: { id: string }, data: object }) => Object.assign(jobs.find(j => (j as unknown as { id: string }).id === where.id)!, data)
  },
  offsiteRepo: { findUnique: async () => ({ repository: 'r', accessKeyId: '', secretAccessKey: '', password: '', region: null }) }
}
const PG = '3f0c1b52-6a7e-4d0e-9a53-0a4a4b1f2c11'
for (const [k, v] of Object.entries(rules)) vi.stubGlobal(k, v)
vi.stubGlobal('createError', (o: { statusMessage: string }) => Object.assign(new Error(o.statusMessage), o))
vi.stubGlobal('useNode', () => node)
vi.stubGlobal('usePrisma', () => prisma)
vi.stubGlobal('unseal', (s: string) => s)
vi.stubGlobal('composeProject', (s: { slug: string }) => ({ slug: s.slug, vars: { U: 'u', D: 'd' } }))
vi.stubGlobal('bindSources', () => [])
vi.stubGlobal('exposesStaged', () => false)
vi.stubGlobal('renderSecretFiles', async () => ({}))
vi.stubGlobal('audit', async (_e: unknown, a: typeof audits[number]) => {
  audits.push(a)
})
vi.stubGlobal('getTemplate', async (slug: string) => ({ backup: slug === 'postgres' ? { files: { exclude: [], before: [], after: [] }, pg: { service: 'db', userVar: 'U', dbVar: 'D' } } : { files: { exclude: [], before: ['save-off'], after: ['save-on'] } } }))
const modules = [await import('../../server/utils/offsite'), await import('../../server/utils/jobs'), await import('../../server/utils/backups'), await import('../../server/utils/deploy')]
for (const m of modules) for (const [k, v] of Object.entries(m)) vi.stubGlobal(k, v)
const { startWithStaged } = await import('../../server/utils/staged')
const { runJob, queueJob, withStackLock, isBusy, stackFree } = await import('../../server/utils/jobs')
const { backupWork, recoverBackups } = await import('../../server/utils/backups')

const game = (policy: object) => ({ id: 'game', slug: 'game', nodeId: 'local', compose: '', templateSlug: 'paper', primaryService: 'mc', vars: [], staging: true, backupPolicy: policy })
/** A restart job as the panel runs it; resolves when it and its follow-up jobs are done. */
async function restart(policy: object, restartRun = true) {
  const stack = game(policy)
  await runJob({ stackId: 'game', action: 'restart', actor: { type: 'user' } }, (l, runId) => startWithStaged(stack, (s) => {
    log += s
    l(s)
  }, async (_v, stopped) => {
    calls.push(stopped ? 'start' : 'plain restart')
    return 0
  }, { restartRun: restartRun ? runId : undefined }))
  await vi.waitFor(() => expect(jobs.every(j => j.status) && !isBusy('game') && !isBusy(PG)).toBe(true))
}

beforeEach(() => {
  calls = []
  rows = []
  jobs.length = 0
  audits.length = 0
  log = ''
  plan = { replace: [{ path: 'a.jar', size: 1 }], remove: [], conflicts: [] }
  filesError = pgError = null
  startExit = 0
  forgetOk = true
})

describe('restart with a backup', () => {
  it('stop, backup, apply, start; upload only after the start, as its own job', async () => {
    await restart({ restart: { offsite: true, pgStackId: PG } })
    expect(calls.slice(0, 5)).toEqual(['game stop', 'pg db', 'files game', 'apply', 'start'])
    expect(calls.slice(5).sort()).toEqual(['push db', 'push game'])
    expect(jobs.map(j => [j.stackId, j.action, j.status]).sort()).toEqual([[PG, 'backup_finish', 'success'], ['game', 'backup_finish', 'success'], ['game', 'restart', 'success']])
    expect(rows.map(r => [r.stackId, r.kind, r.status, r.restart])).toEqual([[PG, 'pg', 'ok', true], ['game', 'files', 'ok', true]])
    expect(audits).toContainEqual(expect.objectContaining({ action: 'backup.create', resourceId: PG, actor: { type: 'system', name: 'restart backup' } }))
  })

  it('also without staged files, and without console hooks', async () => {
    plan = { replace: [], remove: [], conflicts: [] }
    await restart({ restart: {} })
    expect(calls).toEqual(['game stop', 'files game', 'start'])
  })

  it('setting absent: as before, no backup', async () => {
    await restart({})
    expect(calls).toEqual(['game stop', 'apply', 'start'])
    plan = { replace: [], remove: [], conflicts: [] }
    calls = []
    await restart({})
    expect(calls).toEqual(['plain restart'])
  })

  it('not a restart (up of a stopped stack): no backup', async () => {
    await restart({ restart: {} }, false)
    expect(calls).toEqual(['game stop', 'apply', 'start'])
  })

  it('last one younger than minHours: no backup; other backups do not count', async () => {
    plan = { replace: [], remove: [], conflicts: [] }
    rows = [row({ id: 'manual' }), row({ id: 'bad', restart: true, status: 'failed' })]
    await restart({ restart: { minHours: 24 } })
    expect(calls).toEqual(['game stop', 'files game', 'start'])
    calls = []
    await restart({ restart: { minHours: 24 } })
    expect(calls).toEqual(['plain restart'])
  })

  it.each([
    ['files backup fails', () => (filesError = new Error('disk full')), { restart: {} }, 'disk full'],
    ['pg dump fails', () => (pgError = new Error('no pg')), { restart: { pgStackId: PG } }, 'no pg'],
    ['database stack gone', () => {}, { restart: { pgStackId: '00000000-0000-4000-8000-000000000000' } }, 'is gone'],
    ['limit rule stop refuses', () => (rows = [row({ id: 'old' })]), { limits: { files: 1 }, rule: 'stop', restart: {} }, 'limit reached']
  ])('%s: nothing applied, started again, job failed, audited', async (_n, arrange, policy, message) => {
    arrange()
    await restart(policy)
    expect(calls).not.toContain('apply')
    expect(calls).toContain('game start')
    expect(calls.indexOf('game start')).toBeGreaterThan(calls.indexOf('game stop'))
    expect(jobs[0]).toMatchObject({ action: 'restart', status: 'failed' })
    expect(log).toContain(message)
    expect(audits).toContainEqual(expect.objectContaining({ action: 'backup.restart', result: 'error', resourceId: 'game' }))
  })

  it('failed backup and no containers to start: falls back to the normal start', async () => {
    filesError = new Error('disk full')
    startExit = 1
    await restart({ restart: {} })
    expect(calls.slice(-2)).toEqual(['game start', 'start'])
    expect(calls).not.toContain('apply')
  })

  it('hung backup: gives up at the time limit, starts again, and the late archive is thrown away', async () => {
    const real = AbortSignal.timeout
    const ctl = new AbortController()
    AbortSignal.timeout = () => ctl.signal
    let finish!: () => void
    const files = vi.spyOn(node.backups, 'files').mockImplementationOnce(() => {
      queueMicrotask(() => ctl.abort())
      return new Promise((r) => {
        finish = () => r({ sizeBytes: 1, sha256: 'a'.repeat(64), exclude: [] })
      })
    })
    try {
      await restart({ restart: {} })
      expect(calls).toEqual(['game stop', 'game start'])
      finish()
      await vi.waitFor(() => expect(rows[0]!.status).toBe('failed'))
    } finally {
      AbortSignal.timeout = real
      files.mockRestore()
    }
  })

  it('panel stopped mid-backup: on boot the stack is started again, ordinary unfinished backups are only marked failed', async () => {
    rows = [row({ id: 'r', restart: true, status: 'running', jobRunId: 'run' }), row({ id: 'm', status: 'running', jobRunId: 'other' }), row({ id: 'done' })]
    await recoverBackups()
    await vi.waitFor(() => expect(jobs).toEqual([expect.objectContaining({ stackId: 'game', action: 'start', status: 'success' })]))
    expect(rows.map(r => r.status)).toEqual(['failed', 'failed', 'ok'])
    expect(calls).toEqual(['game start'])
  })

  it('busy database stack: waits, then counts as a failed backup', async () => {
    vi.useFakeTimers()
    try {
      let free!: () => void
      const held = withStackLock(PG, () => new Promise<void>(r => (free = r)))
      const done = startWithStaged(game({ restart: { pgStackId: PG } }), s => (log += s), async () => 0, { restartRun: 'r' })
      await vi.advanceTimersByTimeAsync(29_000)
      expect(calls).toEqual([]) // the long wait comes before the stop
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await done).toBe(1)
      expect(calls).toEqual(['game stop', 'game start'])
      expect(log).toContain('DB is busy')
      free()
      await held
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('local and off-site retention', () => {
  const ago = (days: number) => new Date(Date.now() - days * DAY)
  const run = (policy: object) => backupWork(game(policy), 'files')(() => {}, 'run')
  const copy = (id: string, days: number, o: Partial<Row> = {}) => row({ id, createdAt: ago(days), offsiteAt: ago(days), offsiteSnapshot: `snap-${id}`, ...o })

  it('over the local limit: a copy inside its period stays as off-site only, one without a copy goes', async () => {
    rows = [copy('a', 3), row({ id: 'b', createdAt: ago(2) }), copy('c', 1)]
    await run({ limits: { files: 1 }, offsiteDays: 30 })
    expect(rows.slice(0, 2).map(r => [r.id, r.offsiteOnly, r.offsiteSnapshot])).toEqual([['a', true, 'snap-a'], ['c', true, 'snap-c']])
    expect(calls.filter(c => /^(rm|forget)/.test(c))).toEqual(['rm game/a', 'rm game/b', 'rm game/c'])
    // Off-site-only rows no longer count: the next backup prunes just the previous local one.
    calls = []
    await run({ limits: { files: 1 }, offsiteDays: 30 })
    expect(calls.filter(c => c.startsWith('rm'))).toHaveLength(1)
  })

  it('without offsiteDays: file, row and snapshot go together, as before', async () => {
    rows = [copy('a', 3)]
    await run({ limits: { files: 1 } })
    expect(rows).toHaveLength(1)
    expect(calls.slice(-2)).toEqual(['rm game/a', 'forget snap-a'])
  })

  it('past the period: off-site-only rows go, local ones lose the copy, pinned ones stay', async () => {
    rows = [copy('gone', 40, { offsiteOnly: true }), copy('local', 40), copy('pin', 40, { offsiteOnly: true, pinned: true })]
    await run({ offsiteDays: 30 })
    expect(calls).toContain('forget snap-gone,snap-local')
    expect(rows.slice(0, 2).map(r => [r.id, r.offsiteSnapshot])).toEqual([['local', null], ['pin', 'snap-pin']])
  })

  it('failed forget: the expired row stays for the next try', async () => {
    forgetOk = false
    rows = [copy('gone', 40, { offsiteOnly: true })]
    await run({ offsiteDays: 30 })
    expect(rows[0]).toMatchObject({ id: 'gone', offsiteSnapshot: 'snap-gone' })
  })
})

describe('queued jobs', () => {
  it('run one after the other once the stack is free', async () => {
    const order: string[] = []
    const job = (n: string) => queueJob({ stackId: 'q', action: n, actor: { type: 'system' } }, async () => {
      order.push(`${n}+`)
      await new Promise(r => setTimeout(r, 5))
      order.push(`${n}-`)
      return 0
    })
    await withStackLock('q', async () => {
      job('a')
      job('b')
      await new Promise(r => setTimeout(r, 5))
      expect(order).toEqual([])
    })
    expect(isBusy('q')).toBe(true) // the first one took over at once
    await vi.waitFor(() => expect(order).toEqual(['a+', 'a-', 'b+', 'b-']))
    expect(await stackFree('q', 1000)).toBe(true)
  })
})
