import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { resourceOverride } from '../../server/utils/backup-rules'
import { composeWithoutInternalPorts, NETWORK_NAME, stackLayout, usesVar, type LayoutStack } from '../../server/utils/network-rules'
import { generateSecret } from '../../server/utils/templates'

const none = { cpus: null, memoryMb: null }
const pg: LayoutStack = {
  slug: 'haven-postgres', primaryService: 'db', internalPorts: [], networks: [],
  compose: 'services:\n  db:\n    image: postgres\n    ports:\n      - "${BIND_ADDRESS}:${PG_PORT}:5432"\n      - "9187:9187"\n'
}
// !override / !reset are compose tags; yaml keeps the value and warns, which is fine here
const load = (s: string) => parse(s, { logLevel: 'silent' })

describe('usesVar', () => {
  it.each([
    ['${PG_PORT}:5432', 'PG_PORT', true],
    ['${PG_PORT:-5432}:5432', 'PG_PORT', true],
    ['${PG_PORT?err}:5432', 'PG_PORT', true],
    ['$PG_PORT:5432', 'PG_PORT', true],
    ['$PG_PORTX:5432', 'PG_PORT', false],
    ['${PG_PORT_2}:5432', 'PG_PORT', false],
    ['5432:5432', 'PG_PORT', false],
    [{ published: '${PG_PORT}', target: 5432 }, 'PG_PORT', true]
  ])('%j uses %s: %s', (entry, key, want) => {
    expect(usesVar(entry, key)).toBe(want)
  })
})

describe('NETWORK_NAME', () => {
  it.each([['haven', true], ['a-1', true], ['-a', false], ['A', false], ['a_b', false], ['a'.repeat(41), false]])('%s', (n, ok) => {
    expect(NETWORK_NAME.test(n)).toBe(ok)
  })
})

describe('stackLayout', () => {
  it('changes nothing by default', () => {
    expect(stackLayout(pg)).toEqual({ ports: {}, networks: {}, external: [] })
  })

  it('drops only the internal port entries', () => {
    expect(stackLayout({ ...pg, internalPorts: ['PG_PORT'] }).ports).toEqual({ db: ['9187:9187'] })
  })

  it('joins every service, keeps default, aliases the primary as the slug', () => {
    const compose = 'services:\n  db:\n    image: postgres\n  exporter:\n    image: x\n    networks: [backend]\n  vpn-client:\n    image: y\n    network_mode: service:db\n'
    const l = stackLayout({ ...pg, compose, networks: ['haven'] })
    expect(l.external).toEqual(['chr-net-haven'])
    expect(l.networks).toEqual({
      db: { 'default': {}, 'chr-net-haven': { aliases: ['haven-postgres-db', 'haven-postgres'] } },
      // has its own networks: default isn't added
      exporter: { 'chr-net-haven': { aliases: ['haven-postgres-exporter'] } }
    })
  })

  it('a single service without primary still gets the slug alias', () => {
    const l = stackLayout({ ...pg, primaryService: null, networks: ['haven'] })
    expect(l.networks.db!['chr-net-haven']).toEqual({ aliases: ['haven-postgres-db', 'haven-postgres'] })
  })

  it('survives unparseable compose', () => {
    expect(stackLayout({ ...pg, compose: 'services: [', networks: ['x'] })).toEqual({ ports: {}, networks: {}, external: ['chr-net-x'] })
  })
})

describe('resourceOverride with layout', () => {
  it('replaces the port list with !override and declares networks external', () => {
    const out = resourceOverride(['db'], none, {}, 'db', [], stackLayout({ ...pg, internalPorts: ['PG_PORT'], networks: ['haven'] }))
    expect(out).toMatch(/ports: !override\n\s+- 9187:9187/)
    expect(load(out).networks).toEqual({ 'chr-net-haven': { external: true } })
    expect(load(out).services.db.networks['chr-net-haven'].aliases).toContain('haven-postgres')
  })

  it('resets an emptied list', () => {
    const out = resourceOverride(['db'], none, {}, 'db', [], stackLayout({ ...pg, internalPorts: ['PG_PORT'], compose: 'services:\n  db:\n    image: postgres\n    ports: ["${PG_PORT}:5432"]\n' }))
    expect(out).toMatch(/ports: !reset \[\]/)
  })

  it('keeps extra ports in the replaced list of the primary', () => {
    const out = resourceOverride(['db'], none, {}, 'db', [{ port: 25570, protocol: 'tcp' }], stackLayout({ ...pg, internalPorts: ['PG_PORT'] }))
    expect(load(out).services.db.ports).toEqual(['9187:9187', '25570:25570/tcp'])
    expect(out).toContain('!override')
  })

  it('writes no anchors when services share aliases objects', () => {
    const compose = 'services:\n  a:\n    image: x\n  b:\n    image: y\n'
    expect(resourceOverride([], none, {}, null, [], stackLayout({ ...pg, compose, primaryService: null, networks: ['n1', 'n2'] }))).not.toMatch(/[&*]a\d/)
  })
})

describe('composeWithoutInternalPorts', () => {
  it('leaves compose alone without internal ports', () => {
    expect(composeWithoutInternalPorts(pg)).toBe(pg.compose)
  })
  it('removes the entries, and the key when none are left', () => {
    expect(load(composeWithoutInternalPorts({ ...pg, internalPorts: ['PG_PORT'] })).services.db.ports).toEqual(['9187:9187'])
    const one = { ...pg, internalPorts: ['PG_PORT'], compose: 'services:\n  db:\n    image: postgres # keep me\n    ports: ["${PG_PORT}:5432"]\n' }
    const out = composeWithoutInternalPorts(one)
    expect(load(out).services.db).toEqual({ image: 'postgres' })
    expect(out).toContain('# keep me')
  })
})

describe('generateSecret', () => {
  it('password format always meets a lower/upper/digit/symbol policy', () => {
    for (let i = 0; i < 500; i++) {
      const s = generateSecret('password')
      expect(s).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[-_])[A-Za-z0-9_-]{24}$/)
    }
  })
  it('key32 is 32 bytes', () => {
    expect(Buffer.from(generateSecret('key32'), 'base64')).toHaveLength(32)
  })
  it('key64 is 64 bytes and matches the openobserve master key pattern', () => {
    const k = generateSecret('key64')
    expect(Buffer.from(k, 'base64')).toHaveLength(64)
    expect(k).toMatch(/^[A-Za-z0-9+/]{85}[AQgw]==$/)
  })
})
