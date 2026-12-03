import { describe, expect, it } from 'vitest'
import { effectiveScopes, ROLE_SCOPES, SCOPES } from '../../shared/utils/scopes'
import { generateToken, hashToken, TOKEN_PREFIX } from '../../server/utils/tokens'

describe('role scopes', () => {
  it('admin has everything', () => expect(ROLE_SCOPES.admin).toEqual(SCOPES))
  it('operator has no admin or unsafe scopes', () => {
    expect(ROLE_SCOPES.operator.some(s => s.startsWith('admin:'))).toBe(false)
    expect(ROLE_SCOPES.operator).not.toContain('stack:unsafe')
    expect(ROLE_SCOPES.operator).not.toContain('template:write')
    expect(ROLE_SCOPES.operator).toContain('stack:deploy')
  })
  it('viewer is read-only', () => {
    expect(ROLE_SCOPES.viewer.every(s => s.endsWith(':read'))).toBe(true)
    expect(ROLE_SCOPES.viewer).toContain('server:files:read')
  })
})

describe('effectiveScopes', () => {
  it.each([
    { scopes: ['stack:read', 'admin:users'], role: 'operator' as const, want: ['stack:read'] },
    { scopes: ['stack:deploy'], role: 'viewer' as const, want: [] },
    { scopes: ['admin:users', 'bogus:scope'], role: 'admin' as const, want: ['admin:users'] },
    { scopes: ['admin:users', 'stack:unsafe'], role: null, want: ['admin:users', 'stack:unsafe'] },
    { scopes: ['nope'], role: null, want: [] }
  ])('$scopes as $role -> $want', ({ scopes, role, want }) => {
    expect(effectiveScopes(scopes, role)).toEqual(want)
  })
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
