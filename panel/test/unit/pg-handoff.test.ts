import { beforeEach, describe, expect, it, vi } from 'vitest'
import { envOf } from '../../server/utils/env-rules'
import { secretEnvNameIssue } from '../../server/utils/secret-render'

/** Hand-off access checks (handoffTarget): who may put a database URL into which stack. */
const PG = '11111111-1111-4111-8111-111111111111'
const APP = '22222222-2222-4222-8222-222222222222'

let granted: Set<string>
let target: Record<string, unknown> | null
let takenEnv: boolean
const scopeCalls: string[] = []

vi.stubGlobal('createError', (o: { statusCode: number, data: { code: string } }) => Object.assign(new Error(o.data.code), o))
vi.stubGlobal('requireScope', async (_e: unknown, scope: string, id?: string) => {
  const key = id ? `${scope}@${id}` : scope
  scopeCalls.push(key)
  if (!granted.has(key)) throw Object.assign(new Error('forbidden'), { statusCode: 403, data: { code: 'forbidden' } })
})
vi.stubGlobal('usePrisma', () => ({
  stack: { findUnique: async () => target },
  secretEnv: { findUnique: async () => (takenEnv ? { name: 'DATABASE_URL' } : null) }
}))
vi.stubGlobal('envOf', envOf)
vi.stubGlobal('secretEnvNameIssue', secretEnvNameIssue)
const { handoffTarget } = await import('../../server/utils/pg')

const ALL = [`stack:secrets@${PG}`, `stack:edit@${APP}`, `stack:secrets@${APP}`, 'network:write']
const pgStack = { id: PG, nodeId: 'local' } as never
const run = (targetId = APP, envName = 'DATABASE_URL', passwordEnvName?: string) => handoffTarget({} as never, pgStack, targetId, envName, passwordEnvName)

beforeEach(() => {
  granted = new Set(ALL)
  target = { id: APP, name: 'app', nodeId: 'local', primaryService: 'web', env: {}, vars: [{ key: 'PORT' }], ports: [] }
  takenEnv = false
  scopeCalls.length = 0
})

describe('handoffTarget scopes', () => {
  it('passes with all four grants and checks each against the right stack', async () => {
    await expect(run()).resolves.toMatchObject({ id: APP })
    expect(scopeCalls.sort()).toEqual([...ALL].sort())
  })
  it.each(ALL)('403 without %s', async (missing) => {
    granted.delete(missing)
    await expect(run()).rejects.toMatchObject({ statusCode: 403 })
  })
  it('stack:edit on the database stack is not enough for the target (no cross-stack escalation)', async () => {
    granted = new Set([`stack:secrets@${PG}`, `stack:edit@${PG}`, 'network:write'])
    await expect(run()).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('handoffTarget target rules', () => {
  const t = () => target as Record<string, unknown>
  it.each([
    ['the database stack itself', PG, () => {}, 422, 'invalid_target'],
    ['a missing stack', APP, () => { target = null }, 404, 'not_found'],
    ['another node', APP, () => { t().nodeId = 'other' }, 422, 'invalid_target'],
    ['no primary service', APP, () => { t().primaryService = null }, 409, 'no_primary'],
    ['env name already secret env', APP, () => { takenEnv = true }, 409, 'env_taken'],
    ['env name already custom env', APP, () => { t().env = { web: { DATABASE_URL: 'x' } } }, 422, 'invalid_env'],
    ['env name a stack variable', APP, () => { t().vars = [{ key: 'DATABASE_URL' }] }, 422, 'invalid_env']
  ] as const)('%s', async (_name, id, setup, statusCode, code) => {
    granted.add(`stack:edit@${PG}`) // so a same-stack target reaches the target rule, not a scope check
    setup()
    await expect(run(id)).rejects.toMatchObject({ statusCode, data: { code } })
  })
  it.each(['COMPOSE_FILE', 'PATH', '1BAD'])('reserved or invalid env name %s', async (envName) => {
    await expect(run(APP, envName)).rejects.toMatchObject({ statusCode: 422, data: { code: 'invalid_env' } })
  })
  it.each([
    ['same as envName', 'DATABASE_URL', () => {}, 422, 'invalid_env'],
    ['reserved', 'DOCKER_HOST', () => {}, 422, 'invalid_env'],
    ['a stack variable', 'DB_PASS', () => { t().vars = [{ key: 'DB_PASS' }] }, 422, 'invalid_env'],
    ['custom env', 'DB_PASS', () => { t().env = { web: { DB_PASS: 'x' } } }, 422, 'invalid_env']
  ] as const)('password env name: %s', async (_n, name, setup, statusCode, code) => {
    setup()
    await expect(run(APP, 'DATABASE_URL', name)).rejects.toMatchObject({ statusCode, data: { code } })
  })
  it('password env name passes when free', async () => {
    await expect(run(APP, 'DATABASE_URL', 'LUCKPERMS_DATA_PASSWORD')).resolves.toMatchObject({ id: APP })
  })
})
