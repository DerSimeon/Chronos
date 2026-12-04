import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { containerTargets, fillSecrets, secretFileName, secretOverride, secretRefs } from '../../server/utils/secret-render'

describe('secretRefs', () => {
  it.each([
    ['one ref', 'secret=${secret:proxy/FORWARDING_SECRET}', [{ slug: 'proxy', key: 'FORWARDING_SECRET' }]],
    ['deduplicated', '${secret:a/X} ${secret:a/X} ${secret:b/X}', [{ slug: 'a', key: 'X' }, { slug: 'b', key: 'X' }]],
    ['plain vars are not secrets', '${X} ${secret:X} $secret:a/X', []],
    ['no traversal or uppercase slug', '${secret:../X} ${secret:A/X} ${secret:a/b/X}', []],
    ['key must start with a letter or _', '${secret:a/1X}', []]
  ])('%s', (_n, text, out) => expect(secretRefs(text)).toEqual(out))
})

describe('fillSecrets', () => {
  it('replaces every occurrence, values stay literal', () => {
    const v = new Map([['a/X', '$& $1 ${secret:b/Y}']])
    expect(fillSecrets('k=${secret:a/X}\nj=${secret:a/X}', v)).toBe('k=$& $1 ${secret:b/Y}\nj=$& $1 ${secret:b/Y}')
  })
  it('throws on a reference without a value', () => {
    expect(() => fillSecrets('${secret:a/X}', new Map())).toThrow('No value for ${secret:a/X}')
  })
})

describe('containerTargets', () => {
  const root = '/srv/chronos/data/stacks/mc/volumes'
  const config = {
    services: {
      server: { volumes: [{ type: 'bind', source: `${root}/data`, target: '/data' }, { type: 'bind', source: `${root}/data/plugins`, target: '/plugins' }] },
      sidecar: { volumes: [{ type: 'volume', source: 'cache', target: '/cache' }] },
      web: { volumes: [{ type: 'bind', source: root, target: '/srv' }] }
    }
  }
  it.each([
    ['plain file', 'data/server.properties', [{ service: 'server', target: '/data/server.properties' }, { service: 'web', target: '/srv/data/server.properties' }]],
    ['longest bind wins', 'data/plugins/x/config.yml', [{ service: 'server', target: '/plugins/x/config.yml' }, { service: 'web', target: '/srv/data/plugins/x/config.yml' }]],
    ['prefix is not a parent', 'database/x', [{ service: 'web', target: '/srv/database/x' }]]
  ])('%s', (_n, rel, out) => expect(containerTargets(config, root, rel)).toEqual(out))
  it('windows paths (dev) normalise', () => {
    const cfg = { services: { s: { volumes: [{ type: 'bind', source: 'F:\\d\\stacks\\mc\\volumes\\data', target: '/data' }] } } }
    expect(containerTargets(cfg, 'F:\\d\\stacks\\mc/volumes', 'data/a.txt')).toEqual([{ service: 's', target: '/data/a.txt' }])
  })
  it('unmounted file has no targets', () => expect(containerTargets({ services: { a: {} } }, root, 'x')).toEqual([]))
})

describe('secretOverride', () => {
  it('binds read-only unless writable', () => {
    const y = parse(secretOverride([
      { service: 'server', target: '/data/a', source: '/run/s/mc/1', writable: false },
      { service: 'server', target: '/data/b', source: '/run/s/mc/2', writable: true }
    ]))
    expect(y).toEqual({ services: { server: { volumes: [
      { type: 'bind', source: '/run/s/mc/1', target: '/data/a', read_only: true },
      { type: 'bind', source: '/run/s/mc/2', target: '/data/b', read_only: false }
    ] } } })
  })
  it('file names are stable and flat', () => {
    expect(secretFileName('data/a')).toBe(secretFileName('data/a'))
    expect(secretFileName('data/a')).not.toBe(secretFileName('data/b'))
    expect(secretFileName('../../etc/passwd')).toMatch(/^[0-9a-f]{24}$/)
  })
})
