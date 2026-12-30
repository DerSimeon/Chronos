import { describe, expect, it } from 'vitest'
import { coversResources, DEFAULT_ROLE_SCOPES as D, effectiveScopes, missingScopes, narrowResources, NO_RESOURCES, readScopeLocked, readScopeOf, roleScopes, SCOPES, withReadScopes, type Scope } from '../../shared/utils/scopes'
import { generateToken, hashToken, TOKEN_PREFIX } from '../../server/utils/tokens'

describe('default role scopes (seeded by the roles migration)', () => {
  it('admin has everything', () => expect(D.admin).toEqual(SCOPES))
  it('operator has no admin or unsafe scopes', () => {
    expect(D.operator.some(s => s.startsWith('admin:'))).toBe(false)
    expect(D.operator).not.toContain('stack:unsafe')
    expect(D.operator).not.toContain('template:write')
    expect(D.operator).toContain('stack:deploy')
  })
  it('database:query comes with no role but admin', () => {
    expect(D.operator).not.toContain('database:query')
    expect(D.viewer).not.toContain('database:query')
  })
  it('viewer is read-only', () => {
    expect(D.viewer.every(s => s.endsWith(':read'))).toBe(true)
    expect(D.viewer).toContain('server:files:read')
  })
})

describe('roleScopes', () => {
  it.each([
    ['admin ignores its stored list', { name: 'admin', scopes: [] }, [...SCOPES]],
    ['custom role keeps its list', { name: 'mod', scopes: ['stack:read', 'server:console'] }, ['stack:read', 'server:console']],
    ['unknown scope ids are dropped', { name: 'mod', scopes: ['stack:read', 'root:everything'] }, ['stack:read']]
  ])('%s', (_n, role, want) => expect(roleScopes(role)).toEqual(want))
})

describe('effectiveScopes', () => {
  it.each([
    { scopes: ['stack:read', 'admin:users'], owner: D.operator, want: ['stack:read'] },
    { scopes: ['stack:deploy'], owner: D.viewer, want: [] },
    { scopes: ['admin:users', 'bogus:scope'], owner: D.admin, want: ['admin:users'] },
    { scopes: ['stack:read'], owner: [] as Scope[], want: [] },
    { scopes: ['admin:users', 'stack:unsafe'], owner: null, want: ['admin:users', 'stack:unsafe'] },
    { scopes: ['nope'], owner: null, want: [] }
  ])('$scopes capped by owner -> $want', ({ scopes, owner, want }) => {
    expect(effectiveScopes(scopes, owner)).toEqual(want)
  })
})

describe('missingScopes (escalation guard)', () => {
  it.each([
    ['subset is fine', ['stack:read', 'stack:edit'], ['stack:read'], []],
    ['more than held', ['stack:read'], ['stack:read', 'admin:users'], ['admin:users']],
    ['unknown scope never passes', [...SCOPES], ['root:everything'], ['root:everything']],
    ['nothing wanted', [], [], []]
  ] as const)('%s', (_n, held, wanted, want) => {
    expect(missingScopes(held as readonly Scope[], wanted)).toEqual(want)
    expect(missingScopes(new Set(held as readonly Scope[]), wanted)).toEqual(want)
  })
})

describe('narrowResources (user + token stack limits)', () => {
  it.each([
    ['both unrestricted', [], [], []],
    ['token limited', ['a'], [], ['a']],
    ['user limited', [], ['a', 'b'], ['a', 'b']],
    ['intersection', ['a', 'b'], ['b', 'c'], ['b']],
    ['disjoint never widens to all', ['a'], ['b'], [NO_RESOURCES]]
  ])('%s', (_n, a, b, want) => expect(narrowResources(a, b)).toEqual(want))
})

describe('coversResources', () => {
  it.each([
    ['unrestricted covers anything', [], ['a', 'b'], true],
    ['subset', ['a', 'b'], ['a'], true],
    ['outside', ['a'], ['a', 'b'], false],
    ['empty grant from a restricted actor is checked by the caller', ['a'], [], true]
  ])('%s', (_n, restricted, ids, want) => expect(coversResources(restricted, ids)).toBe(want))
})

describe('tokens', () => {
  it('generates prefixed, unique, hashed tokens', () => {
    const a = generateToken()
    const b = generateToken()
    expect(a.token.startsWith(TOKEN_PREFIX)).toBe(true)
    expect(a.token.length).toBeGreaterThan(40)
    expect(a.token).not.toBe(b.token)
    expect(a.prefix).toBe(a.token.slice(0, 12))
    expect(a.hash).toBe(hashToken(a.token))
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(a.hash).not.toContain(a.token)
  })
})

describe('read scopes in pickers', () => {
  it.each([
    ['stack:edit', 'stack:read'],
    ['stack:secrets', 'stack:read'],
    ['server:files:write', 'server:files:read'],
    ['backup:restore', 'backup:read'],
    ['network:write', 'network:read'],
    ['stack:read', undefined],
    ['server:power', undefined],
    ['admin:users', undefined],
    ['database:write', 'database:read'],
    ['database:query', undefined] // must not bring pg backup downloads along
  ])('%s builds on %s', (s, read) => expect(readScopeOf(s)).toBe(read))

  it('ticking adds the read scope only if the picker offers it', () => {
    expect(withReadScopes(['server:files:write'], () => true)).toEqual(['server:files:write', 'server:files:read'])
    expect(withReadScopes(['stack:edit', 'stack:read'], () => true)).toEqual(['stack:edit', 'stack:read'])
    expect(withReadScopes(['stack:edit'], s => s !== 'stack:read')).toEqual(['stack:edit'])
  })

  it.each([
    [['stack:read', 'stack:edit'], 'stack:read', true],
    [['stack:read'], 'stack:read', false],
    [['server:files:read', 'server:power'], 'server:files:read', false],
    [['stack:read', 'stack:edit'], 'stack:edit', false]
  ])('%j locks %s: %s', (scopes, s, locked) => expect(readScopeLocked(scopes, s)).toBe(locked))
})
