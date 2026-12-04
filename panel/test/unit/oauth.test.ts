import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AGENT_SCOPES, decodeClientId, elevatedUnconfirmed, encodeClientId, issueCode, pkceOk, redirectAllowed, takeCode, validRedirectUri } from '../../server/utils/oauth'
import { safeNext } from '../../shared/utils/next'

// Before any describe body runs: client ids are built at collection time.
process.env.CHRONOS_MASTER_KEY ??= randomBytes(32).toString('base64')

describe('validRedirectUri (what a client may register)', () => {
  it.each([
    ['https://claude.ai/api/mcp/auth_callback', true],
    ['http://127.0.0.1:33418/callback', true],
    ['http://localhost:6274/oauth/callback', true],
    ['http://[::1]:8080/cb', true],
    ['http://example.com/cb', false],
    ['http://127.0.0.1.evil.com/cb', false],
    ['https://example.com/cb#frag', false],
    ['https://user:pw@example.com/cb', false],
    ['javascript:alert(1)', false],
    ['myapp://cb', false],
    ['not a url', false]
  ])('%s -> %s', (uri, ok) => expect(validRedirectUri(uri)).toBe(ok))
})

describe('redirectAllowed (authorize request vs registration)', () => {
  const reg = ['http://127.0.0.1:33418/callback', 'https://claude.ai/api/mcp/auth_callback']
  it.each([
    ['http://127.0.0.1:33418/callback', true],
    ['http://127.0.0.1:51000/callback', true], // loopback port may change (RFC 8252)
    ['https://claude.ai/api/mcp/auth_callback', true],
    ['http://127.0.0.1:51000/other', false],
    ['http://localhost:33418/callback', false], // other loopback name is another registration
    ['http://127.0.0.1:33418/callback?x=1', false],
    ['https://claude.ai:444/api/mcp/auth_callback', false],
    ['https://claude.ai/api/mcp/auth_callback/', false],
    ['https://evil.com/api/mcp/auth_callback', false]
  ])('%s -> %s', (uri, ok) => expect(redirectAllowed(reg, uri)).toBe(ok))
})

describe('pkceOk (S256)', () => {
  const verifier = randomBytes(40).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  it.each([
    ['matching verifier', verifier, challenge, true],
    ['other verifier', randomBytes(40).toString('base64url'), challenge, false],
    ['plain method (verifier = challenge)', challenge, challenge, false],
    ['too short', 'abc', createHash('sha256').update('abc').digest('base64url'), false],
    ['bad characters', `${verifier}!`, createHash('sha256').update(`${verifier}!`).digest('base64url'), false]
  ])('%s', (_, v, c, ok) => expect(pkceOk(v, c)).toBe(ok))
})

describe('client ids are signed registrations', () => {
  const id = encodeClientId({ name: 'Claude Code', redirectUris: ['http://127.0.0.1:1/cb'] })
  it('round trips', () => expect(decodeClientId(id)).toEqual({ name: 'Claude Code', redirectUris: ['http://127.0.0.1:1/cb'] }))
  it.each([
    ['tampered body', id.replace(/^mcp_./, m => m.slice(0, 4) + (m[4] === 'A' ? 'B' : 'A'))],
    ['forged body, old mac', `mcp_${Buffer.from(JSON.stringify({ n: 'x', r: ['https://evil.com/cb'] })).toString('base64url')}.${id.split('.')[1]}`],
    ['no mac', id.split('.')[0]!],
    ['other prefix', id.replace('mcp_', 'abc_')],
    ['garbage', 'mcp_..']
  ])('%s is rejected', (_, bad) => expect(decodeClientId(bad)).toBeNull())
})

describe('authorization codes', () => {
  const grant = { clientId: 'c', clientName: 'n', redirectUri: 'http://127.0.0.1/cb', challenge: 'x', userId: 'u', scopes: [], resourceIds: [], days: 1 }
  it('work once', () => {
    const code = issueCode(grant)
    expect(takeCode(code)?.userId).toBe('u')
    expect(takeCode(code)).toBeNull()
  })
  it('unknown code', () => expect(takeCode('nope')).toBeNull())
})

describe('admin-level scopes for agents', () => {
  it.each(['stack:unsafe', 'stack:secrets', 'admin:users', 'admin:tokens', 'admin:audit', 'admin:offsite'])('%s is not advertised', s =>
    expect((AGENT_SCOPES as readonly string[]).includes(s)).toBe(false))
  it.each([
    [['stack:read'], false, false],
    [['stack:read', 'admin:users'], false, true],
    [['stack:secrets'], false, true],
    [['admin:tokens'], true, false],
    [[], false, false]
  ])('%j confirmed=%s -> refused=%s', (scopes, confirmed, refused) => expect(elevatedUnconfirmed(scopes, confirmed)).toBe(refused))
})

describe('safeNext (after sign-in)', () => {
  it.each([
    ['/oauth/authorize?client_id=x', '/oauth/authorize?client_id=x'],
    ['/stacks', '/stacks'],
    ['//evil.com', '/'],
    ['/\\evil.com', '/'],
    ['https://evil.com', '/'],
    [undefined, '/'],
    [['/a'], '/']
  ])('%j -> %s', (v, want) => expect(safeNext(v)).toBe(want))
})
