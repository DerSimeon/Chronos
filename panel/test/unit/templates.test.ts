import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { templateSchema } from '../../server/utils/templates'
import { lintRawCompose } from '../../server/utils/compose-lint'
import { composeVarRefs, parseTemplate, resolveTemplateValues, templateCompose, type Template } from '../../server/utils/templates'
import { toSample } from '../../server/node/local/containers'

const dir = path.resolve(__dirname, '../../server/assets/templates')
const builtins = readdirSync(dir).filter(f => f.endsWith('.yaml')).map(f => [f, parseTemplate(readFileSync(path.join(dir, f), 'utf8'))] as const)

describe('built-in templates', () => {
  it('exist', () => expect(builtins.map(([f]) => f).sort()).toEqual(['cloudflared.yaml', 'husk.yaml', 'jda-bot.yaml', 'openobserve.yaml', 'paper.yaml', 'postgres.yaml', 'silofs.yaml', 'valkey.yaml', 'velocity.yaml', 'vigil-worker.yaml']))

  it.each(builtins)('%s is consistent', (_f, t) => {
    const declared = new Set(t.variables.map(v => v.key))
    expect(composeVarRefs(t.compose).filter(r => !declared.has(r))).toEqual([])
    // Secrets may be used only through secret files (${secret:<stack>/<VAR>}), not the compose.
    // Switches of optional services/volumes need not appear in the compose.
    const switches = [...Object.values(t.optionalServices), ...Object.values(t.optionalVolumes)]
    const unused = t.variables.filter(v => v.type !== 'secret' && !switches.includes(v.key) && !composeVarRefs(t.compose).includes(v.key))
    expect(unused.map(v => v.key)).toEqual([])
    expect(lintRawCompose(t.compose).issues).toEqual([])
    const services = Object.keys((lintRawCompose(t.compose).doc as { services: object }).services)
    if (t.primaryService) expect(services).toContain(t.primaryService)
    if (t.console) expect(t.compose).toMatch(/stdin_open: true[\s\S]*tty: true/)
    expect(new Set(t.variables.map(v => v.key)).size).toBe(t.variables.length)
    const mounted = [...t.compose.matchAll(/\.\/volumes\/([^:\s]+):/g)].map(m => m[1]!)
    for (const f of t.configFiles) expect(mounted.some(m => f.path.startsWith(`${m}/`))).toBe(true)
    for (const [svc, key] of Object.entries(t.optionalServices)) {
      expect(services).toContain(svc)
      expect(t.variables.find(v => v.key === key)?.type).toBe('boolean')
    }
    for (const [vol, key] of Object.entries(t.optionalVolumes)) {
      expect(t.compose).toContain(`- ${vol}\n`)
      expect(t.variables.find(v => v.key === key)?.type).toBe('boolean')
    }
    // With every optional service and volume off, the rest still lints (no depends_on left on a removed service)
    expect(lintRawCompose(templateCompose(t, [])).issues).toEqual([])
  })
})

const t: Template = parseTemplate(`
slug: t
name: T
kind: server
version: 1
variables:
  - { key: EULA, label: e, type: boolean, required: true }
  - { key: VER, label: v, type: string, default: LATEST, pattern: '^(LATEST|\\d+\\.\\d+)$' }
  - { key: MAX, label: m, type: number, default: 20, min: 1, max: 100 }
  - { key: MODE, label: mo, type: select, options: [a, b], default: a }
  - { key: PASS, label: p, type: secret, generate: true }
  - { key: PORT, label: po, type: port, default: 25565 }
compose: "services: {s: {image: x}}"
`)

describe('resolveTemplateValues', () => {
  it('applies defaults and generates secrets', () => {
    const r = resolveTemplateValues(t, { EULA: true })
    expect(r.issues).toEqual([])
    const byKey = Object.fromEntries(r.vars.map(v => [v.key, v]))
    expect(byKey.EULA!.value).toBe('true')
    expect(byKey.VER!.value).toBe('LATEST')
    expect(byKey.MAX!.value).toBe('20')
    expect(byKey.MODE!.value).toBe('a')
    expect(byKey.PASS!.secret).toBe(true)
    expect(byKey.PASS!.value!.length).toBeGreaterThanOrEqual(20)
    expect(r.ports).toEqual([{ key: 'PORT', protocol: 'tcp', requested: 25565, explicit: false }])
  })

  it.each([
    ['EULA not accepted', { EULA: false }, 'EULA'],
    ['bad pattern', { EULA: true, VER: '1.21; echo pwned' }, 'VER'],
    ['number out of range', { EULA: true, MAX: 1000 }, 'MAX'],
    ['not a number', { EULA: true, MAX: 'abc' }, 'MAX'],
    ['bad select', { EULA: true, MODE: 'c' }, 'MODE'],
    ['bad port', { EULA: true, PORT: 70000 }, 'PORT']
  ])('%s', (_n, input, key) => {
    expect(resolveTemplateValues(t, input).issues.map(i => i.path)).toEqual([key])
  })

  it('keeps stored secrets when left empty, and marks explicit ports', () => {
    const r = resolveTemplateValues(t, { EULA: 'true', PASS: '', PORT: '25600' }, new Set(['PASS']))
    expect(r.vars.find(v => v.key === 'PASS')).toEqual({ key: 'PASS', secret: true })
    expect(r.ports[0]).toEqual({ key: 'PORT', protocol: 'tcp', requested: 25600, explicit: true })
  })
})

describe('templateCompose', () => {
  const opt = {
    optionalServices: { b: 'ON', c: 'ON' },
    compose: 'services:\n  a:\n    image: x\n    # kept\n    depends_on:\n      b: { condition: service_healthy }\n      d: { condition: service_started }\n  b:\n    image: y\n  c:\n    image: z\n    depends_on:\n      b: { condition: service_started }\n  d:\n    image: w\n'
  }
  const services = (vars: { key: string, value?: string }[]) => {
    const doc = lintRawCompose(templateCompose(opt, vars)).doc as { services: Record<string, { depends_on?: object }> }
    return Object.fromEntries(Object.entries(doc.services).map(([k, v]) => [k, Object.keys(v.depends_on ?? {})]))
  }
  it.each([
    ['on', [{ key: 'ON', value: 'true' }], { a: ['b', 'd'], b: [], c: ['b'], d: [] }],
    ['off', [{ key: 'ON', value: 'false' }], { a: ['d'], d: [] }],
    ['missing', [], { a: ['d'], d: [] }],
    ['secret kept without value', [{ key: 'ON' }], { a: ['d'], d: [] }]
  ])('%s', (_n, vars, expected) => expect(services(vars)).toEqual(expected))
  it('returns the compose untouched when nothing is off, and keeps comments', () => {
    expect(templateCompose(opt, [{ key: 'ON', value: 'true' }])).toBe(opt.compose)
    expect(templateCompose(opt, [])).toContain('# kept')
  })

  it('drops optional volume entries unless their variable is true', () => {
    const t = { optionalServices: {}, optionalVolumes: { './volumes/b:/b:ro': 'ON' }, compose: 'services:\n  a:\n    image: x\n    volumes:\n      - ./volumes/b:/b:ro\n  c:\n    image: y\n    volumes:\n      - ./volumes/b:/b:ro\n      - ./volumes/d:/d\n' }
    const vols = (vars: { key: string, value?: string }[]) => {
      const doc = lintRawCompose(templateCompose(t, vars)).doc as { services: Record<string, { volumes?: string[] }> }
      return Object.fromEntries(Object.entries(doc.services).map(([k, v]) => [k, v.volumes]))
    }
    expect(vols([])).toEqual({ a: undefined, c: ['./volumes/d:/d'] })
    expect(vols([{ key: 'ON', value: 'true' }])).toEqual({ a: ['./volumes/b:/b:ro'], c: ['./volumes/b:/b:ro', './volumes/d:/d'] })
  })
})

describe('composeVarRefs', () => {
  it('ignores $$ escapes and reads defaults', () => {
    expect(composeVarRefs('a: ${A}\nb: $${NOT}\nc: ${C:-x}\nd: $$HOME')).toEqual(['A', 'C'])
  })
})

describe('toSample', () => {
  it('computes cpu and memory like docker stats', () => {
    const s = toSample({
      read: 't',
      cpu_stats: { cpu_usage: { total_usage: 2_000 }, system_cpu_usage: 20_000, online_cpus: 4 },
      precpu_stats: { cpu_usage: { total_usage: 1_000 }, system_cpu_usage: 10_000 },
      memory_stats: { usage: 500, limit: 1000, stats: { inactive_file: 100 } },
      networks: { eth0: { rx_bytes: 10, tx_bytes: 20 }, eth1: { rx_bytes: 1, tx_bytes: 2 } }
    })
    expect(s).toEqual({ at: 't', cpuPercent: 40, memoryBytes: 400, memoryLimitBytes: 1000, netRxBytes: 11, netTxBytes: 22 })
  })
})

describe('backup.files.exclude', () => {
  const spec = (exclude: string[]) => templateSchema.safeParse({ slug: 'x', name: 'x', kind: 'service', version: 1, variables: [], compose: 'services: {}', backup: { files: { exclude } } }).success
  it.each([
    [['pg'], true],
    [['data/cache', 'logs'], true],
    [['..'], false],
    [['data/../..'], false],
    [['.'], false],
    [['/etc'], false],
    [['a\b'], false],
    [['a//b'], false]
  ])('%j -> %s', (exclude, ok) => expect(spec(exclude)).toBe(ok))
  it('defaults to an empty backup section', () => {
    expect(templateSchema.parse({ slug: 'x', name: 'x', kind: 'service', version: 1, variables: [], compose: '' }).backup).toEqual({ files: { exclude: [], before: [], after: [] } })
  })
})

describe('staging flag', () => {
  it.each(['paper', 'velocity'])('%s.yaml has staging on', (slug) => {
    expect(builtins.find(([f]) => f === `${slug}.yaml`)![1].staging).toBe(true)
  })
  it('defaults to off when the template omits it', () => expect(t.staging).toBe(false))
})
