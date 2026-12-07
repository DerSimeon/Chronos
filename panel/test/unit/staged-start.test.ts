import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BindDenied, PathDenied } from '../../server/node/driver'
import { bindSources, exposesStaged } from '../../server/utils/compose-lint'
import type { StagedPlan } from '../../server/utils/staged-rules'

// Driver and secret rendering mocked; `calls` records the order of side effects.
let calls: string[] = []
let plan: StagedPlan
let config: unknown = { services: { app: { volumes: [{ type: 'bind', source: '/data/stacks/s/volumes/data' }] } } }
let applyError: Error | null = null
let bindError: Error | null = null
let containers: { project: string, service: string, state: string }[] = []
const audits: unknown[] = []

const node = {
  stackDir: (slug: string) => `/data/stacks/${slug}`,
  projectContainers: async () => containers,
  composeConfig: vi.fn(async () => ({ ok: true as const, config })),
  ensureBindDirs: vi.fn(async () => {
    calls.push('binds')
    if (bindError) throw bindError
  }),
  compose: vi.fn(async (_p: unknown, args: string[]) => {
    calls.push(`compose ${args.join(' ')}`)
    return { exitCode: 0, output: '' }
  }),
  staged: {
    check: vi.fn(async () => {
      calls.push('check')
      return plan
    }),
    apply: vi.fn(async () => {
      calls.push('apply')
      if (applyError) throw applyError
    })
  }
}
vi.stubGlobal('createError', (o: { statusCode: number, data: { code: string } }) => Object.assign(new Error(o.data.code), o))
vi.stubGlobal('useNode', () => node)
vi.stubGlobal('composeProject', (s: { slug: string }) => ({ slug: s.slug, vars: {} }))
vi.stubGlobal('bindSources', bindSources)
vi.stubGlobal('exposesStaged', exposesStaged)
vi.stubGlobal('renderSecretFiles', async () => {
  calls.push('renderSecretFiles')
  return { SECRET: 'x' }
})
vi.stubGlobal('audit', async (_e: unknown, a: unknown) => {
  audits.push(a)
})
// runJob needs a DB row; the work never finishes in the lock test.
vi.stubGlobal('usePrisma', () => ({ jobRun: { create: async () => ({ id: 'run' }), update: async () => ({}) } }))

vi.stubGlobal('prepareBinds', (await import('../../server/utils/deploy')).prepareBinds)
const { startWithStaged, hasStaged } = await import('../../server/utils/staged')
const { runJob, withStackLock } = await import('../../server/utils/jobs')

const stack = { id: 'id', slug: 's', nodeId: 'local', compose: '', primaryService: 'app', vars: [], staging: true }
const replacePlan: StagedPlan = { replace: [{ path: 'data/plugins/a.jar', size: 1 }], remove: ['data/plugins/b.jar'], conflicts: [] }
const start = async (vars: Record<string, string>, stopped: boolean) => {
  calls.push(`start ${JSON.stringify(vars)}${stopped ? ' stopped' : ''}`)
  return 0
}
const noLog = () => {}

beforeEach(() => {
  calls = []
  plan = replacePlan
  applyError = null
  bindError = null
  containers = [{ project: 'chr-s', service: 'app', state: 'running' }, { project: 'chr-other', service: 'gone', state: 'running' }]
  audits.length = 0
  config = { services: { app: { volumes: [{ type: 'bind', source: '/data/stacks/s/volumes/data' }] } } }
})

describe('startWithStaged', () => {
  it('staged files: check, stop, apply, render, start; one audit entry', async () => {
    expect(await startWithStaged(stack, noLog, start)).toBe(0)
    expect(calls).toEqual(['check', 'binds', 'compose stop', 'apply', 'binds', 'renderSecretFiles', 'start {"SECRET":"x"} stopped'])
    expect(audits).toEqual([expect.objectContaining({ action: 'stack.staged.apply', result: 'ok', detail: { replaced: ['data/plugins/a.jar'], deleted: ['data/plugins/b.jar'] } })])
  })

  it.each([
    ['staging off', { ...stack, staging: false }, replacePlan, []],
    ['empty plan', stack, { replace: [], remove: [], conflicts: [] }, ['check']]
  ])('%s: render and start only', async (_n, s, p, pre) => {
    plan = p
    expect(await startWithStaged(s, noLog, start)).toBe(0)
    expect(calls).toEqual([...pre, 'binds', 'renderSecretFiles', 'start {"SECRET":"x"}'])
    expect(audits).toEqual([])
  })

  it('conflicts: 409 staged_conflict before any stop', async () => {
    plan = { ...replacePlan, conflicts: ['data: is a folder in volumes'] }
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({ statusCode: 409, data: { code: 'staged_conflict' } })
    expect(calls).toEqual(['check'])
  })

  it('conflicts only (nothing to replace or delete): still 409, no stop, no apply', async () => {
    plan = { replace: [], remove: [], conflicts: ['x: is not a regular file in staged'] }
    expect(await hasStaged(stack)).toBe(true)
    calls = []
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({ statusCode: 409, data: { code: 'staged_conflict' } })
    expect(calls).toEqual(['check'])
  })

  it.each([
    ['bind on staged/', { services: { app: { volumes: [{ type: 'bind', source: '/data/stacks/s/staged' }] } } }],
    ['bind on the stack dir', { services: { app: { volumes: [{ type: 'bind', source: '/data/stacks/s' }] } } }]
  ])('%s: 409 staged_exposed, nothing stopped', async (_n, c) => {
    config = c
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({ statusCode: 409, data: { code: 'staged_exposed' } })
    expect(calls).toEqual(['check'])
  })

  it('running orphan container of the project: 409 staged_conflict, nothing stopped', async () => {
    containers.push({ project: 'chr-s', service: 'gone', state: 'running' }, { project: 'chr-s', service: 'old', state: 'exited' })
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({
      statusCode: 409, data: { code: 'staged_conflict' }, statusMessage: 'Staged files cannot be applied: orphan container gone is running; run Up to remove it'
    })
    expect(calls).toEqual(['check'])
  })

  it('compose config failing: refuses to apply blind', async () => {
    node.composeConfig.mockResolvedValueOnce({ ok: false, error: 'bad' } as never)
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({ statusCode: 502, data: { code: 'compose_failed' } })
    expect(calls).toEqual(['check'])
  })

  it('bind source through a link: 409 bind_link before any stop', async () => {
    bindError = new PathDenied('volumes/data')
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({
      statusCode: 409, data: { code: 'bind_link' }, statusMessage: 'Bind mount volumes/data goes through a symbolic link'
    })
    expect(calls).toEqual(['check', 'binds'])
  })

  it.each([[true], [false]])('bind source the panel may not open (staged %s): 409 bind_denied before any stop', async (staged) => {
    if (!staged) plan = { replace: [], remove: [], conflicts: [] }
    bindError = new BindDenied('volumes/locked/data')
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({
      statusCode: 409, data: { code: 'bind_denied' }, statusMessage: 'The panel may not open bind mount volumes/locked/data; check folder permissions'
    })
    expect(calls).toEqual(['check', 'binds'])
  })

  it('nothing staged, bind source through a link: 409 bind_link, nothing started', async () => {
    plan = { replace: [], remove: [], conflicts: [] }
    bindError = new PathDenied('volumes/data')
    await expect(startWithStaged(stack, noLog, start)).rejects.toMatchObject({ statusCode: 409, data: { code: 'bind_link' } })
    expect(calls).toEqual(['check', 'binds'])
  })

  it('nothing staged, compose config failing: starts as before (compose reports the error)', async () => {
    plan = { replace: [], remove: [], conflicts: [] }
    node.composeConfig.mockResolvedValueOnce({ ok: false, error: 'bad' } as never)
    expect(await startWithStaged(stack, noLog, start)).toBe(0)
    expect(calls).toEqual(['check', 'renderSecretFiles', 'start {"SECRET":"x"}'])
  })

  it('apply failing: error propagates, stack stays stopped, audited as error', async () => {
    applyError = new Error('disk full')
    await expect(startWithStaged(stack, noLog, start)).rejects.toThrow('disk full')
    expect(calls).toEqual(['check', 'binds', 'compose stop', 'apply'])
    expect(audits).toEqual([expect.objectContaining({ action: 'stack.staged.apply', result: 'error' })])
  })

  it('stop failing: returns its exit code, nothing applied', async () => {
    node.compose.mockResolvedValueOnce({ exitCode: 3, output: '' })
    expect(await startWithStaged(stack, noLog, start)).toBe(3)
    expect(calls).toEqual(['check', 'binds'])
  })

  it('hasStaged', async () => {
    expect(await hasStaged(stack)).toBe(true)
    expect(await hasStaged({ ...stack, staging: false })).toBe(false)
    plan = { replace: [], remove: [], conflicts: [] }
    expect(await hasStaged(stack)).toBe(false)
  })
})

describe('withStackLock', () => {
  it('409 busy while a job holds the stack; releases on throw', async () => {
    let finish!: (n: number) => void
    await runJob({ stackId: 'locked', action: 'backup', actor: { type: 'system' } }, () => new Promise(r => (finish = r)))
    await expect(withStackLock('locked', async () => 1)).rejects.toMatchObject({ statusCode: 409, data: { code: 'busy' } })
    finish(0)
    await vi.waitFor(() => expect(withStackLock('locked', async () => 2)).resolves.toBe(2))
    await expect(withStackLock('x', async () => {
      throw new Error('boom')
    })).rejects.toThrow('boom')
    expect(await withStackLock('x', async () => 3)).toBe(3)
  })
})
