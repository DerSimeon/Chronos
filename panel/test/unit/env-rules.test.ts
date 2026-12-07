import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { composeServices, envIssues, envOf, escapeEnv, stackEnvSchema } from '../../server/utils/env-rules'
import { resourceOverride } from '../../server/utils/backup-rules'

const services = ['bot', 'db']

describe('envIssues', () => {
  it.each([
    ['bad name', { bot: { '1A': 'x' } }, /Letters/],
    ['dash in name', { bot: { 'A-B': 'x' } }, /Letters/],
    ['extra port var', { bot: { CHRONOS_PORT_1: '1' } }, /Reserved/],
    ['unknown service', { web: { A: '1' } }, /not in the compose/],
    ['secret env clash on primary', { bot: { TOKEN: 'x' } }, /secret env/],
    ['NUL in value', { bot: { A: 'a\u0000b' } }, /NUL/],
    ['value too long', { bot: { A: 'x'.repeat(4097) } }, /4096/]
  ])('%s', (_n, env, msg) => {
    const issues = envIssues(env, services, ['TOKEN'], 'bot')
    expect(issues).toHaveLength(1)
    expect(issues[0]!.message).toMatch(msg)
  })

  it('more than 100 vars', () => {
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`V${i}`, '1']))
    expect(envIssues({ bot: many }, services, [], 'bot').some(i => /100/.test(i.message))).toBe(true)
  })

  it('accepts good input; secret names only clash on the primary service', () => {
    expect(envIssues({ bot: { A: 'p$x', JVM_OPTS: '-Xmx1G', MULTI: 'a\nb' }, db: { TOKEN: 'ok' } }, services, ['TOKEN'], 'bot')).toEqual([])
    expect(envIssues({}, [], [], null)).toEqual([])
  })
})

describe('stackEnvSchema', () => {
  it('refuses __proto__ as a name (a record parse would drop it silently)', () => {
    expect(stackEnvSchema.safeParse(JSON.parse('{"bot":{"__proto__":"x"}}')).success).toBe(false)
    expect(stackEnvSchema.safeParse(JSON.parse('{"__proto__":{"A":"x"}}')).success).toBe(false)
    expect(stackEnvSchema.safeParse({ bot: { A: 'x' } }).success).toBe(true)
  })
})

describe('escapeEnv', () => {
  it('drops unknown services and empty maps, doubles $', () => {
    expect(escapeEnv({ bot: { A: 'p$x${HOME}' }, gone: { B: '1' }, db: {} }, services)).toEqual({ bot: { A: 'p$$x$${HOME}' } })
  })
})

describe('envOf / composeServices', () => {
  it('falls back to {} for unparseable rows', () => {
    expect(envOf({ env: { bot: { A: 1 } } })).toEqual({})
    expect(envOf({ env: null })).toEqual({})
    expect(envOf({ env: { bot: { A: '1' } } })).toEqual({ bot: { A: '1' } })
  })
  it('lists compose services, [] when broken', () => {
    expect(composeServices('services:\n  bot: {image: x}\n  db: {image: y}\n')).toEqual(['bot', 'db'])
    expect(composeServices(': :')).toEqual([])
  })
})

describe('resourceOverride env', () => {
  it('merges custom env last on the primary (wins over JVM_OPTS), and on other services', () => {
    const out = parse(resourceOverride(['bot'], { cpus: null, memoryMb: null }, { jvmOpts: '-Xmx1G' }, 'bot', [{ port: 9000, protocol: 'tcp' }], undefined, { bot: { JVM_OPTS: '-Xmx2G', A: '1' }, db: { B: 'x$$y' } })).services
    expect(out.bot.environment).toEqual({ JVM_OPTS: '-Xmx2G', CHRONOS_PORT_1: '9000', A: '1' })
    expect(out.db).toEqual({ environment: { B: 'x$$y' } })
  })
  it('env values are always quoted strings (compose would read 1_000 or 0b101 as numbers)', () => {
    const text = resourceOverride([], { cpus: null, memoryMb: null }, {}, null, [], undefined, { bot: { A: '1_000', B: '0b101', C: 'plain' } })
    expect(text).toContain('A: "1_000"')
    expect(text).toContain('B: "0b101"')
    expect(text).toContain('C: "plain"')
  })
  it('no env = unchanged output', () => {
    expect(parse(resourceOverride(['web'], { cpus: null, memoryMb: null }, {}, null, [], undefined, {}))).toEqual({ services: {} })
  })
})
