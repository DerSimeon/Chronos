import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { AGENT_SCOPES, checkAuthorizeRequest, decodeClientId, elevatedUnconfirmed, encodeClientId, grantableScopes, issueCode, metadataUrlOk, parseClientMetadata, pkceOk, publicAddress, redirectAllowed, takeCode, validRedirectUri } from '../../server/utils/oauth'
import type { Scope } from '../../shared/utils/scopes'
import { safeNext } from '../../shared/utils/next'

// Before any describe body runs: client ids are built at collection time.
process.env.CHRONOS_MASTER_KEY ??= randomBytes(32).toString('base64')
process.env.CHRONOS_PUBLIC_URL = 'https://panel.example.com'
vi.stubGlobal('createError', (o: { statusCode: number, data: { code: string } }) => Object.assign(new Error(o.data.code), o))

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
  it.each(['stack:unsafe', 'stack:secrets', 'database:query', 'admin:users', 'admin:tokens', 'admin:audit', 'admin:offsite'])('%s is not advertised', s =>
    expect((AGENT_SCOPES as readonly string[]).includes(s)).toBe(false))
  it.each([
    [['stack:read'], false, false],
    [['stack:read', 'admin:users'], false, true],
    [['stack:secrets'], false, true],
    [['database:query'], false, true],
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

describe('checkAuthorizeRequest (client, redirect, resource)', () => {
  const client = encodeClientId({ name: 'Claude Code', redirectUris: ['http://127.0.0.1:33418/callback'] })
  const ok = {
    response_type: 'code', client_id: client, redirect_uri: 'http://127.0.0.1:40000/callback',
    code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', resource: 'https://panel.example.com/mcp'
  }
  it('accepts a valid request', async () => expect((await checkAuthorizeRequest(ok)).client.name).toBe('Claude Code'))
  it.each([
    ['resource with trailing slash', { resource: 'https://panel.example.com/mcp/' }, null],
    ['other panel', { resource: 'https://other.example.com/mcp' }, 'oauth_invalid_target'],
    ['panel root, not /mcp', { resource: 'https://panel.example.com' }, 'oauth_invalid_target'],
    ['http scheme', { resource: 'http://panel.example.com/mcp' }, 'oauth_invalid_target'],
    ['missing resource', { resource: undefined }, 'oauth_invalid_request'],
    ['plain PKCE', { code_challenge_method: 'plain' }, 'oauth_invalid_request'],
    ['short challenge', { code_challenge: 'abc' }, 'oauth_invalid_request'],
    ['implicit flow', { response_type: 'token' }, 'oauth_invalid_request'],
    ['forged client id', { client_id: client.slice(0, -2) + 'xx' }, 'oauth_invalid_client'],
    ['metadata URL that is not allowed', { client_id: 'https://127.0.0.1/meta.json' }, 'oauth_invalid_client'],
    ['unregistered redirect', { redirect_uri: 'https://evil.com/callback' }, 'oauth_invalid_redirect']
  ])('%s', async (_, patch, code) => {
    const p = checkAuthorizeRequest({ ...ok, ...patch })
    if (code) await expect(p).rejects.toMatchObject({ statusCode: 400, data: { code } })
    else await expect(p).resolves.toBeTruthy()
  })
})

describe('grantableScopes (capped by the user role)', () => {
  it.each([
    [['stack:read', 'server:power'], ['stack:read', 'server:power']],
    [['admin:users'], ['admin:users']], // offered, but only behind the elevated confirmation
    [[], []]
  ])('%j -> %j', (held, want) => expect([...grantableScopes(new Set(held as Scope[]))].sort()).toEqual([...want].sort()))
})

describe('publicAddress (metadata fetch target)', () => {
  it.each([
    ['8.8.8.8', true],
    ['2606:4700::1111', true],
    ['127.0.0.1', false],
    ['10.0.0.5', false],
    ['172.20.0.1', false],
    ['192.168.1.1', false],
    ['169.254.169.254', false],
    ['100.64.0.1', false],
    ['0.0.0.0', false],
    ['::1', false],
    ['::', false],
    ['::ffff:127.0.0.1', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['not-an-ip', false]
  ])('%s -> %s', (ip, ok) => expect(publicAddress(ip)).toBe(ok))
})

describe('metadataUrlOk (client id as URL)', () => {
  it.each([
    ['https://claude.ai/oauth/claude-code-client-metadata', true],
    ['https://app.example.com/.well-known/client.json', true],
    ['http://app.example.com/client.json', false],
    ['https://app.example.com/', false],
    ['https://app.example.com/c.json?x=1', false],
    ['https://app.example.com/c.json#f', false],
    ['https://u:p@app.example.com/c.json', false],
    ['https://127.0.0.1/c.json', false],
    ['https://[::1]/c.json', false],
    ['https://localhost/c.json', false]
  ])('%s -> %s', (u, ok) => expect(metadataUrlOk(u)).toBe(ok))
})

describe('parseClientMetadata', () => {
  const id = 'https://app.example.com/client.json'
  const doc = { client_id: id, client_name: 'App', redirect_uris: ['http://localhost:9000/cb'] }
  it('accepts a matching document', () => expect(parseClientMetadata(id, doc)).toEqual({ name: 'App', redirectUris: ['http://localhost:9000/cb'] }))
  it('names a nameless client after its host', () => expect(parseClientMetadata(id, { ...doc, client_name: undefined })?.name).toBe('app.example.com'))
  it.each([
    ['other client_id', { ...doc, client_id: 'https://evil.com/client.json' }],
    ['bad redirect', { ...doc, redirect_uris: ['http://evil.com/cb'] }],
    ['no redirects', { ...doc, redirect_uris: [] }],
    ['confidential client', { ...doc, token_endpoint_auth_method: 'client_secret_basic' }],
    ['not an object', 'hello']
  ])('%s is rejected', (_, d) => expect(parseClientMetadata(id, d)).toBeNull())
})
