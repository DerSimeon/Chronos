import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import * as z from 'zod'
import type { H3Event } from 'h3'
import { AGENT_ELEVATED, SCOPES, type Scope } from '../../shared/utils/scopes'
import { hashToken } from './tokens'

/**
 * OAuth 2.1 for MCP clients (PLAN "MCP server for agents"): the panel is the authorization server and the resource.
 * Public clients only, authorization code + PKCE S256. A sign-in ("grant") is an ApiToken row of kind `oauth`.
 */

export const ACCESS_TTL_S = 3600
export const CODE_TTL_MS = 60_000
export const GRANT_DAYS = [1, 7, 30, 90] as const

/** Advertised in scopes_supported (what clients ask for by default). */
export const AGENT_SCOPES: readonly Scope[] = SCOPES.filter(s => !AGENT_ELEVATED.includes(s))
/** True when a consent picks elevated scopes without the explicit confirmation. */
export const elevatedUnconfirmed = (scopes: readonly string[], confirmed: boolean) =>
  !confirmed && scopes.some(s => (AGENT_ELEVATED as readonly string[]).includes(s))

export function publicUrl() {
  return (process.env.CHRONOS_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}
/** RFC 8707 resource indicator: tokens are only for this panel's MCP endpoint. */
export const mcpResource = () => `${publicUrl()}/mcp`

const b64url = (b: Buffer) => b.toString('base64url')
const sha256 = (s: string) => createHash('sha256').update(s).digest()

// --- client ids ---------------------------------------------------------------------------------------------------
// Dynamic Client Registration is unauthenticated, so it stores nothing: the client id is the registration itself,
// signed with a key derived from the master key. Nobody can flood the database with clients.

export interface OAuthClient { name: string, redirectUris: string[] }
const CLIENT_PREFIX = 'mcp_'

function clientKey() {
  return Buffer.from(hkdfSync('sha256', Buffer.from(process.env.CHRONOS_MASTER_KEY ?? '', 'base64'), '', 'chronos oauth client id', 32))
}

export function encodeClientId(c: OAuthClient) {
  const body = b64url(Buffer.from(JSON.stringify({ n: c.name, r: c.redirectUris })))
  return `${CLIENT_PREFIX}${body}.${b64url(createHmac('sha256', clientKey()).update(body).digest())}`
}

export function decodeClientId(id: string): OAuthClient | null {
  if (!id.startsWith(CLIENT_PREFIX) || id.length > 4096) return null
  const [body, mac] = id.slice(CLIENT_PREFIX.length).split('.')
  if (!body || !mac) return null
  const want = createHmac('sha256', clientKey()).update(body).digest()
  const got = Buffer.from(mac, 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const j = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { n: string, r: string[] }
    return { name: j.n, redirectUris: j.r }
  } catch {
    return null
  }
}

// --- Client ID Metadata Documents ---------------------------------------------------------------------------------
// A client id may also be an https URL that serves the client's metadata (MCP 2025-11-25, draft-ietf-oauth-client-id-
// metadata-document). The panel fetches it while the user is on the consent page. It is an outbound request to a URL
// that anyone can pick, so: https only, public addresses only, no redirects, 5 s, 5 KB.

const PRIVATE = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(net, bits, 'ipv6')

/** False for loopback, private, link-local, CGNAT and multicast addresses (IPv4-mapped IPv6 is checked as IPv4). */
export function publicAddress(ip: string) {
  const family = isIP(ip)
  return family !== 0 && !PRIVATE.check(ip, family === 6 ? 'ipv6' : 'ipv4')
}

/** The shape a metadata URL must have: https, a path, no credentials, query or fragment, no IP literal. */
export function metadataUrlOk(id: string) {
  let u: URL
  try {
    u = new URL(id)
  } catch {
    return false
  }
  return u.protocol === 'https:' && u.pathname.length > 1 && !u.search && !u.hash && !u.username && !u.password
    && isIP(u.hostname.replace(/^\[|\]$/g, '')) === 0 && u.hostname.includes('.')
}

const metadataSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(80).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  token_endpoint_auth_method: z.literal('none').default('none')
})

/** The fetched document must name itself and only list redirect URIs we would accept at registration. */
export function parseClientMetadata(id: string, doc: unknown): OAuthClient | null {
  const r = metadataSchema.safeParse(doc)
  if (!r.success || r.data.client_id !== id || !r.data.redirect_uris.every(validRedirectUri)) return null
  return { name: r.data.client_name ?? new URL(id).hostname, redirectUris: r.data.redirect_uris }
}

const METADATA_MAX = 5 * 1024
const METADATA_TTL_MS = 5 * 60_000
// ponytail: per-process cache, 5 min, no Cache-Control parsing; fine for a handful of clients.
const metadataCache = new Map<string, { client: OAuthClient, until: number }>()

async function fetchClientMetadata(id: string): Promise<OAuthClient | null> {
  const hit = metadataCache.get(id)
  if (hit && hit.until > Date.now()) return hit.client
  // ponytail: the address is checked, then fetch resolves again (DNS rebinding window); pin the address if that matters.
  const addrs = await lookup(new URL(id).hostname, { all: true }).catch(() => [])
  if (!addrs.length || !addrs.every(a => publicAddress(a.address))) return null
  try {
    const res = await fetch(id, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } })
    if (!res.ok || Number(res.headers.get('content-length') ?? 0) > METADATA_MAX) return null
    const body = await res.text()
    if (body.length > METADATA_MAX) return null
    const client = parseClientMetadata(id, JSON.parse(body))
    if (client) metadataCache.set(id, { client, until: Date.now() + METADATA_TTL_MS })
    return client
  } catch {
    return null
  }
}

/** A signed registration (DCR) or a metadata URL (CIMD). */
export const resolveClient = (id: string) => id.startsWith('https://') ? (metadataUrlOk(id) ? fetchClientMetadata(id) : Promise.resolve(null)) : Promise.resolve(decodeClientId(id))

// --- redirect URIs ------------------------------------------------------------------------------------------------

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

/** Registrable redirect URIs: https anywhere, http only to this machine (native apps, RFC 8252). No fragments. */
export function validRedirectUri(uri: string) {
  let u: URL
  try {
    u = new URL(uri)
  } catch {
    return false
  }
  if (u.hash || u.username || u.password) return false
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname))
}

/** Exact match with a registered URI; loopback URIs may use another port (RFC 8252 §7.3). */
export function redirectAllowed(registered: readonly string[], given: string) {
  if (registered.includes(given)) return true
  let g: URL
  try {
    g = new URL(given)
  } catch {
    return false
  }
  if (g.protocol !== 'http:' || !LOOPBACK.has(g.hostname)) return false
  return registered.some((r) => {
    const u = new URL(r)
    return u.protocol === 'http:' && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search
  })
}

// --- PKCE ---------------------------------------------------------------------------------------------------------

export const pkceChallengeSchema = z.string().regex(/^[\w-]{43}$/)

/** RFC 7636 S256: the verifier's sha256, base64url, equals the challenge. */
export function pkceOk(verifier: string, challenge: string) {
  if (!/^[\w.~-]{43,128}$/.test(verifier)) return false
  const got = Buffer.from(b64url(sha256(verifier)))
  const want = Buffer.from(challenge)
  return got.length === want.length && timingSafeEqual(got, want)
}

// --- authorization codes ------------------------------------------------------------------------------------------
// ponytail: codes live 60 s in this process's memory; a restart drops pending sign-ins (the agent just retries).

export interface CodeGrant {
  clientId: string
  clientName: string
  redirectUri: string
  challenge: string
  userId: string
  scopes: Scope[]
  resourceIds: string[]
  days: number
  expires: number
}
const codes = new Map<string, CodeGrant>()

export function issueCode(g: Omit<CodeGrant, 'expires'>) {
  const now = Date.now()
  for (const [k, v] of codes) if (v.expires < now) codes.delete(k)
  const code = b64url(randomBytes(32))
  codes.set(sha256(code).toString('hex'), { ...g, expires: now + CODE_TTL_MS })
  return code
}

/** One use: the code is gone after this, valid or not. */
export function takeCode(code: string): CodeGrant | null {
  const key = sha256(code).toString('hex')
  const g = codes.get(key)
  codes.delete(key)
  return g && g.expires >= Date.now() ? g : null
}

// --- tokens -------------------------------------------------------------------------------------------------------

export const ACCESS_PREFIX = 'chra_'
export const REFRESH_PREFIX = 'chrr_'
const newSecret = (prefix: string) => prefix + b64url(randomBytes(32))

function tokenPair() {
  const access = newSecret(ACCESS_PREFIX)
  const refresh = newSecret(REFRESH_PREFIX)
  return {
    access, refresh,
    data: { hash: hashToken(access), prefix: access.slice(0, 12), refreshHash: hashToken(refresh), expiresAt: new Date(Date.now() + ACCESS_TTL_S * 1000) }
  }
}
const tokenResponse = (p: { access: string, refresh: string }, scopes: string[]) =>
  ({ access_token: p.access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: p.refresh, scope: scopes.join(' ') })

export async function createGrant(g: CodeGrant) {
  const p = tokenPair()
  const row = await usePrisma().apiToken.create({
    data: {
      ...p.data,
      kind: 'oauth',
      name: g.clientName,
      clientIdHash: hashToken(g.clientId),
      clientHost: new URL(g.redirectUri).host,
      userId: g.userId,
      scopes: g.scopes,
      resourceIds: g.resourceIds,
      grantExpiresAt: new Date(Date.now() + g.days * 86_400_000)
    }
  })
  return { row, body: tokenResponse(p, g.scopes) }
}

export type RefreshResult
  = | { ok: true, body: ReturnType<typeof tokenResponse>, tokenId: string }
    | { ok: false, reused?: { tokenId: string } }

/** Rotates the refresh token. Presenting the previous one again revokes the grant: someone else has a copy. */
export async function refreshGrant(refresh: string, clientId: string): Promise<RefreshResult> {
  const db = usePrisma()
  const hash = hashToken(refresh)
  const reused = await db.apiToken.findUnique({ where: { prevRefreshHash: hash } })
  if (reused) {
    if (!reused.revokedAt) await db.apiToken.update({ where: { id: reused.id }, data: { revokedAt: new Date() } })
    return { ok: false, reused: { tokenId: reused.id } }
  }
  const t = await db.apiToken.findUnique({ where: { refreshHash: hash }, include: { user: true } })
  if (!t || t.kind !== 'oauth' || t.revokedAt || !t.grantExpiresAt || t.grantExpiresAt < new Date() || t.user?.disabledAt) return { ok: false }
  if (t.clientIdHash !== hashToken(clientId)) return { ok: false }
  const p = tokenPair()
  // Conditional on the old hash: two concurrent refreshes with one token, only one wins.
  const { count } = await db.apiToken.updateMany({ where: { id: t.id, refreshHash: hash }, data: { ...p.data, prevRefreshHash: hash } })
  if (count !== 1) return { ok: false }
  return { ok: true, body: tokenResponse(p, t.scopes), tokenId: t.id }
}

// --- errors -------------------------------------------------------------------------------------------------------

/** OAuth error body (RFC 6749 §5.2), not the panel's createError shape: clients parse `error`. */
export function oauthError(event: H3Event, error: string, description?: string, status = 400) {
  setResponseStatus(event, status)
  setResponseHeader(event, 'cache-control', 'no-store')
  return { error, ...(description ? { error_description: description } : {}) }
}

// --- authorization request ----------------------------------------------------------------------------------------

export const authorizeRequestSchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().max(4096),
  redirect_uri: z.string().max(2000),
  code_challenge: pkceChallengeSchema,
  code_challenge_method: z.literal('S256'),
  state: z.string().max(1000).optional(),
  scope: z.string().max(2000).optional(),
  resource: z.string().max(2000)
})
export type AuthorizeRequest = z.infer<typeof authorizeRequestSchema>

/** Checks the client's request; throws 400 with a reason the consent page shows (never redirects to an unchecked URI). */
export async function checkAuthorizeRequest(input: unknown) {
  const r = authorizeRequestSchema.safeParse(input)
  if (!r.success) throw createError({ statusCode: 400, statusMessage: `Invalid sign-in request: ${r.error.issues[0]?.path.join('.')}`, data: { code: 'oauth_invalid_request' } })
  const client = await resolveClient(r.data.client_id)
  if (!client) throw createError({ statusCode: 400, statusMessage: 'Unknown client', data: { code: 'oauth_invalid_client' } })
  if (!redirectAllowed(client.redirectUris, r.data.redirect_uri)) throw createError({ statusCode: 400, statusMessage: 'Redirect URI not registered for this client', data: { code: 'oauth_invalid_redirect' } })
  if (r.data.resource.replace(/\/+$/, '') !== mcpResource()) throw createError({ statusCode: 400, statusMessage: `This sign-in is for ${r.data.resource}, not ${mcpResource()}`, data: { code: 'oauth_invalid_target' } })
  return { req: r.data, client }
}

/** Where the browser goes after the user decides (RFC 6749 §4.1.2 + RFC 9207 `iss`). */
export function authorizeRedirect(req: AuthorizeRequest, params: Record<string, string>) {
  const u = new URL(req.redirect_uri)
  for (const [k, v] of Object.entries({ ...params, ...(req.state !== undefined ? { state: req.state } : {}), iss: publicUrl() })) u.searchParams.set(k, v)
  return u.toString()
}

/** What this user may hand an agent: their role's scopes (elevated ones need confirmation). */
export const grantableScopes = (held: ReadonlySet<Scope>) => SCOPES.filter(s => held.has(s))

// --- /mcp tools call the REST handlers in-process ------------------------------------------------------------------
// Agent tokens are only valid on /mcp (RFC 8707 audience). The tools reach the REST handlers with the same token and
// this per-process key, so every scope check, stack limit and audit entry is the handler's own.

export const MCP_INTERNAL_HEADER = 'x-chronos-mcp'
export const MCP_INTERNAL_KEY = b64url(randomBytes(32))

/** The agent's own IP, passed along so audit entries of in-process calls show it (only trusted with the key). */
export const MCP_IP_HEADER = 'x-chronos-mcp-ip'

/** A REST call made by a /mcp tool (carries this process's key). */
export function isMcpInternal(event: H3Event) {
  const k = Buffer.from(getHeader(event, MCP_INTERNAL_HEADER) ?? '')
  const want = Buffer.from(MCP_INTERNAL_KEY)
  return k.length === want.length && timingSafeEqual(k, want)
}

export function oauthTokenAllowedHere(event: H3Event) {
  return /^\/mcp(?:[/?]|$)/.test(event.path) || isMcpInternal(event)
}
