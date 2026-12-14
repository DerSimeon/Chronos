import type { H3Event } from 'h3'

export interface Principal {
  type: 'user' | 'token'
  /** user id, or token id */
  id: string
  name: string
  /** Set for sessions and user-owned tokens; null for service-account tokens. */
  userId: string | null
  /** Role name of the user (session or user-owned token); null for service-account tokens. */
  role: string | null
  scopes: Set<Scope>
  /** Empty = not restricted to specific resources. */
  resourceIds: string[]
}

/**
 * The principal of an API token (`Bearer ...`), or null if it is unknown, revoked, expired or its owner disabled.
 * Agent (oauth) tokens only where `oauthOk` (/mcp and its in-process calls, or a link it issued: backup-download).
 */
export async function principalFromBearer(auth: string, oauthOk: boolean): Promise<Principal | null> {
  const db = usePrisma()
  const t = await db.apiToken.findUnique({
    where: { hash: hashToken(auth.slice(7).trim()) },
    include: { user: { include: { roleRef: true } }, serviceAccount: true }
  })
  if (!t || t.revokedAt || (t.expiresAt && t.expiresAt < new Date())) return null
  const owner = t.user ?? t.serviceAccount
  if (!owner || owner.disabledAt) return null
  if (t.kind === 'oauth' && !oauthOk) return null

  if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000) {
    db.apiToken.update({ where: { id: t.id }, data: { lastUsedAt: new Date() } }).catch(() => {})
  }
  return {
    type: 'token',
    id: t.id,
    name: `${t.user ? t.user.username : `sa:${t.serviceAccount!.name}`}/${t.name}`,
    userId: t.userId,
    role: t.user?.role ?? null,
    // A user's token never exceeds what the user may do now: role scopes and stack access both cap it.
    scopes: new Set(effectiveScopes(t.scopes, t.user ? roleScopes(t.user.roleRef) : null)),
    resourceIds: narrowResources(t.resourceIds, t.user?.resourceIds ?? [])
  }
}

async function resolvePrincipal(event: H3Event): Promise<Principal | null> {
  const db = usePrisma()
  const auth = getHeader(event, 'authorization')

  if (auth?.startsWith('Bearer ')) return principalFromBearer(auth, oauthTokenAllowedHere(event))

  const session = await getUserSession(event)
  if (!session.user) return null
  const u = await db.user.findUnique({ where: { id: session.user.id }, include: { roleRef: true } })
  if (!u || u.disabledAt) {
    await clearUserSession(event)
    return null
  }
  // The UI reads role and scopes from the cookie: refresh it when an admin changed the role or its scopes.
  const fresh = sessionUser(u)
  if (JSON.stringify(fresh) !== JSON.stringify(session.user)) await writeSession(event, u)
  return { type: 'user', id: u.id, name: u.username, userId: u.id, role: u.role, scopes: new Set(fresh.scopes), resourceIds: u.resourceIds }
}

export async function getPrincipal(event: H3Event) {
  if (event.context.principal === undefined) event.context.principal = await resolvePrincipal(event)
  return event.context.principal as Principal | null
}

export async function requirePrincipal(event: H3Event) {
  const p = await getPrincipal(event)
  if (!p) throw createError({ statusCode: 401, statusMessage: 'Unauthorized', data: { code: 'unauthorized' } })
  return p
}

/** Browser session only: actions that must not be done with an API token (e.g. minting own tokens). */
export async function requireSessionUser(event: H3Event) {
  const p = await requirePrincipal(event)
  if (p.type !== 'user') throw createError({ statusCode: 403, statusMessage: 'Requires a browser session', data: { code: 'session_required' } })
  return p
}

export async function requireScope(event: H3Event, scope: Scope, resourceId?: string) {
  const p = await requirePrincipal(event)
  const resourceOk = !resourceId || p.resourceIds.length === 0 || p.resourceIds.includes(resourceId)
  if (!p.scopes.has(scope) || !resourceOk) {
    await audit(event, { action: 'access.denied', result: 'denied', resourceId, detail: { scope, path: event.path } })
    throw createError({ statusCode: 403, statusMessage: `Missing scope ${scope}`, data: { code: 'forbidden', scope } })
  }
  return p
}
