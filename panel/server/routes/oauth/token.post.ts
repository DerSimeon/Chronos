import * as z from 'zod'

const body = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string().max(200),
    redirect_uri: z.string().max(2000),
    client_id: z.string().max(4096),
    code_verifier: z.string().max(200),
    resource: z.string().max(2000).optional()
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: z.string().max(200),
    client_id: z.string().max(4096)
  })
])

/** OAuth token endpoint (public clients, PKCE). Form-encoded per RFC 6749; JSON accepted too. Public. */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const r = body.safeParse(await readBody(event).catch(() => null))
  if (!r.success) return oauthError(event, 'invalid_request', r.error.issues[0]?.message)
  const b = r.data

  if (b.grant_type === 'refresh_token') {
    const res = await refreshGrant(b.refresh_token, b.client_id)
    if (res.ok) return res.body
    if (res.reused) {
      await audit(event, { action: 'oauth.refresh_reused', result: 'denied', resourceType: 'token', resourceId: res.reused.tokenId, actor: { type: 'anonymous' }, detail: { revoked: true } })
    }
    return oauthError(event, 'invalid_grant')
  }

  const g = takeCode(b.code)
  if (!g || g.clientId !== b.client_id || g.redirectUri !== b.redirect_uri || !pkceOk(b.code_verifier, g.challenge)) {
    await audit(event, { action: 'oauth.token', result: 'denied', actor: { type: 'anonymous' }, detail: { reason: g ? 'mismatch' : 'unknown_code' } })
    return oauthError(event, 'invalid_grant')
  }
  if (b.resource && b.resource !== mcpResource()) return oauthError(event, 'invalid_target', `resource must be ${mcpResource()}`)
  const user = await usePrisma().user.findUnique({ where: { id: g.userId } })
  if (!user || user.disabledAt) return oauthError(event, 'invalid_grant')
  const { row, body: tokens } = await createGrant(g)
  await audit(event, {
    action: 'oauth.token', actor: { type: 'user', id: user.id, name: user.username }, resourceType: 'token', resourceId: row.id,
    detail: { client: g.clientName, host: row.clientHost, scopes: g.scopes, resourceIds: g.resourceIds, days: g.days }
  })
  return tokens
})
