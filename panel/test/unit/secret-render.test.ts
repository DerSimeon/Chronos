import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { containerTargets, fillSecrets, FOLDER_COPY_MAX_BYTES, FOLDER_COPY_MAX_FILES, folderCopyable, isBindRoot, parseSecretRef, refValue, secretEnvNameIssue, secretFileName, secretOverride, secretRefs } from '../../server/utils/secret-render'

describe('secretRefs', () => {
  it.each([
    ['one ref', 'secret=${secret:proxy/FORWARDING_SECRET}', [{ slug: 'proxy', key: 'FORWARDING_SECRET' }]],
    ['deduplicated', '${secret:a/X} ${secret:a/X} ${secret:b/X}', [{ slug: 'a', key: 'X' }, { slug: 'b', key: 'X' }]],
    ['plain vars are not secrets', '${X} ${secret:X} $secret:a/X', []],
    ['no traversal or uppercase slug', '${secret:../X} ${secret:A/X} ${secret:a/b/X}', []],
    ['key must start with a letter or _', '${secret:a/1X}', []],
    ['#password is its own ref', '${secret:db/U_URL} ${secret:db/U_URL#password}', [{ slug: 'db', key: 'U_URL' }, { slug: 'db', key: 'U_URL', part: 'password' }]],
    ['no other parts', '${secret:db/U_URL#user} ${secret:db/U_URL#}', []]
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
  it('binds read-only unless writable, and never lets Docker create a missing source', () => {
    const y = parse(secretOverride([
      { service: 'server', target: '/data/a', source: '/run/s/mc/1', writable: false },
      { service: 'server', target: '/data/b', source: '/run/s/mc/2', writable: true }
    ]))
    expect(y).toEqual({ services: { server: { volumes: [
      { type: 'bind', source: '/run/s/mc/1', target: '/data/a', read_only: true, bind: { create_host_path: false } },
      { type: 'bind', source: '/run/s/mc/2', target: '/data/b', read_only: false, bind: { create_host_path: false } }
    ] } } })
  })
  it('file names are stable and flat', () => {
    expect(secretFileName('data/a')).toBe(secretFileName('data/a'))
    expect(secretFileName('data/a')).not.toBe(secretFileName('data/b'))
    expect(secretFileName('../../etc/passwd')).toMatch(/^[0-9a-f]{24}$/)
  })
})

describe('secret env', () => {
  it.each([
    ['haven-proxy/FORWARDING_SECRET', { slug: 'haven-proxy', key: 'FORWARDING_SECRET' }],
    ['a/b', { slug: 'a', key: 'b' }],
    ['Haven/KEY', null],
    ['haven/1KEY', null],
    ['haven/KEY/x', null],
    ['../etc/KEY', null],
    ['haven', null],
    ['db/CHRONOS_DB_U_URL#password', { slug: 'db', key: 'CHRONOS_DB_U_URL', part: 'password' }],
    ['db/U_URL#user', null],
    ['db/U_URL#password#password', null]
  ])('ref %s', (ref, out) => expect(parseSecretRef(ref)).toEqual(out))

  it.each([
    ['PAPER_VELOCITY_SECRET', null],
    ['_x', null],
    ['1X', 'Letters, digits and _ only, not starting with a digit'],
    ['A-B', 'Letters, digits and _ only, not starting with a digit'],
    ['A=B', 'Letters, digits and _ only, not starting with a digit'],
    ['PATH', 'Reserved name'],
    ['home', 'Reserved name'],
    ['COMPOSE_PROJECT_NAME', 'Reserved name'],
    ['DOCKER_HOST', 'Reserved name'],
    ['MEMORY', 'Already a variable of this stack']
  ])('name %s', (name, issue) => expect(secretEnvNameIssue(name, ['MEMORY', 'EULA'])).toBe(issue))

  it.each([
    ['MEMORY', true, null], // own secret var of the same name: one value
    ['MEMORY', false, 'Already a variable of this stack'],
    ['PATH', true, 'Reserved name']
  ])('name %s sameVar=%s', (name, sameVar, issue) => expect(secretEnvNameIssue(name, ['MEMORY'], sameVar)).toBe(issue))

  it('override lists names only, sorted, on the primary service', () => {
    const y = parse(secretOverride([], { service: 'server', names: ['B', 'A'] }))
    expect(y).toEqual({ services: { server: { environment: ['A', 'B'] } } })
  })
  it('override merges mounts and env on one service', () => {
    const y = parse(secretOverride([{ service: 'server', target: '/data/config', source: '/run/s/mc/1', writable: true }], { service: 'server', names: ['X'] }))
    expect(y).toEqual({ services: { server: { volumes: [{ type: 'bind', source: '/run/s/mc/1', target: '/data/config', read_only: false, bind: { create_host_path: false } }], environment: ['X'] } } })
  })
  it('no env, no environment key', () => expect(parse(secretOverride([], null))).toEqual({ services: {} }))
})

describe('writable folder copy', () => {
  const f = (size = 10) => ({ type: 'file', size })
  it.each([
    ['plain files', [f(), f()], false, true],
    ['empty folder', [], false, true],
    ['subfolder hides content', [f(), { type: 'dir', size: 0 }], false, false],
    ['symlink', [{ type: 'symlink', size: 0 }], false, false],
    ['mount root', [f()], true, false],
    ['too many files', Array.from({ length: FOLDER_COPY_MAX_FILES + 1 }, () => f()), false, false],
    ['too big', [f(FOLDER_COPY_MAX_BYTES), f(1)], false, false]
  ])('%s', (_n, entries, root, ok) => expect(folderCopyable(entries, root)).toBe(ok))

  const root = '/srv/chronos/data/stacks/mc/volumes'
  const cfg = { services: { server: { volumes: [{ type: 'bind', source: `${root}/data`, target: '/data' }, { type: 'volume', source: 'x', target: '/x' }] } } }
  it.each([
    ['data', true],
    ['data/config', false],
    ['dat', false]
  ])('bind root %s', (rel, out) => expect(isBindRoot(cfg, root, rel)).toBe(out))
})

describe('#password refs', () => {
  const pw = { slug: 'db', key: 'U_URL', part: 'password' as const }
  it('fills the password and the whole URL side by side', () => {
    const url = 'postgres://u:p%40ss%2F%3A@db-postgres:5432/app'
    const values = new Map([['db/U_URL', refValue({ slug: 'db', key: 'U_URL' }, url)!], ['db/U_URL#password', refValue(pw, url)!]])
    expect(fillSecrets('url=${secret:db/U_URL}\npw=${secret:db/U_URL#password}', values)).toBe(`url=${url}\npw=p@ss/:`)
  })
  it.each([
    ['not a URL', 'hunter2'],
    ['URL without password', 'postgres://u@h/db'],
    ['bad escape', 'postgres://u:%E0%A4@h/db']
  ])('null for %s', (_n, v) => expect(refValue(pw, v)).toBeNull())
})
