import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import * as rules from '../../server/utils/backup-rules'

// Nitro auto-imports: the real rules, and a driver that records what gets written.
for (const [name, value] of Object.entries(rules)) vi.stubGlobal(name, value)
const writeCompose = vi.fn(async (_slug: string, _yaml: string, _override: string) => {})
vi.stubGlobal('useNode', () => ({ writeCompose, composeConfig: async () => ({ ok: false, error: '' }) }))
vi.stubGlobal('composeProject', (s: { slug: string }) => ({ slug: s.slug, vars: {} }))
const { assertBudget, stackOverride } = await import('../../server/utils/resources')
vi.stubGlobal('assertBudget', assertBudget)
vi.stubGlobal('stackOverride', stackOverride)
const { deployWork } = await import('../../server/utils/deploy')

const HEALTHCHECK = {
  test: ['CMD', 'mc-monitor', 'status', '--skip-readiness-check', '--host', 'localhost', '--port', '25565'],
  interval: '30s', timeout: '20s', retries: 3, start_period: '3m'
}
/** An existing Paper stack: its stored compose predates the healthcheck. */
const paper = {
  id: 'id', slug: 'mc', nodeId: 'local', templateSlug: 'paper' as string | null, primaryService: 'server' as string | null, staging: true,
  compose: 'services:\n  server:\n    image: itzg/minecraft-server:latest\n  db:\n    image: postgres\n',
  cpuLimit: null as number | null, memoryLimitMb: null as number | null, resourceOptions: {}, internalPorts: [], networks: [], ports: [], env: {}, vars: []
}
const services = (s: typeof paper) => parse(stackOverride(s)).services

beforeEach(() => {
  vi.stubEnv('CHRONOS_BUDGET_CPUS', '')
  vi.stubEnv('CHRONOS_BUDGET_MEMORY', '')
  writeCompose.mockClear()
})

describe('Paper healthcheck in the override', () => {
  it('goes on the primary service of an existing Paper stack only', () => {
    expect(services(paper)).toEqual({ server: { healthcheck: HEALTHCHECK } })
  })

  it('is added next to the other overrides', () => {
    expect(services({ ...paper, memoryLimitMb: 2048 }).server).toEqual({ deploy: { resources: { limits: { memory: '2048M' } } }, healthcheck: HEALTHCHECK })
  })

  it.each([
    ['its own', 'services:\n  server:\n    image: x\n    healthcheck:\n      test: [CMD, "true"]\n'],
    ['one from a YAML merge key', 'x-base: &base\n  healthcheck:\n    test: [CMD, "true"]\nservices:\n  server:\n    <<: *base\n    image: x\n']
  ])('leaves a stack with %s healthcheck alone', (_name, compose) => {
    expect(services({ ...paper, compose })).toEqual({})
  })

  it.each(['velocity', null])('leaves a non-Paper stack alone (template %s)', (templateSlug) => {
    expect(services({ ...paper, templateSlug })).toEqual({})
  })

  it('never invents a service the compose does not have', () => {
    expect(services({ ...paper, primaryService: 'gone' })).toEqual({})
    expect(services({ ...paper, compose: ': :' })).toEqual({})
  })

  it.each(['up', 'redeploy'])('%s rewrites the override of a stack whose compose is never saved again', async (action) => {
    await deployWork(paper, action)
    const [slug, compose, override] = writeCompose.mock.calls[0]!
    expect([slug, compose]).toEqual(['mc', paper.compose])
    expect(parse(override).services.server.healthcheck).toEqual(HEALTHCHECK)
  })
})
