const RENEW_DAYS = 90

/**
 * Sets the expiry to now + 90 days, keeping the token value. Browser session only: a token must never be able to
 * extend its own (or another token's) life. Owner, or admin:tokens for any token (service accounts included).
 */
export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const id = getRouterParam(event, 'id')!
  const db = usePrisma()
  const t = await db.apiToken.findUnique({ where: { id } })
  if (!t) throw createError({ statusCode: 404, statusMessage: 'Token not found', data: { code: 'not_found' } })
  if (t.userId !== p.userId) await requireScope(event, 'admin:tokens')
  if (t.revokedAt) throw createError({ statusCode: 409, statusMessage: 'Token is revoked', data: { code: 'token_revoked' } })
  if (!t.expiresAt) throw createError({ statusCode: 409, statusMessage: 'Token never expires', data: { code: 'token_no_expiry' } })
  if (t.kind === 'oauth') throw createError({ statusCode: 409, statusMessage: 'Agent sign-ins renew themselves; sign the agent in again for a longer one', data: { code: 'token_oauth' } })
  const expiresAt = new Date(Date.now() + RENEW_DAYS * 86_400_000)
  const record = await db.apiToken.update({ where: { id }, data: { expiresAt }, select: tokenSelect })
  await audit(event, { action: 'token.renew', resourceType: 'api_token', resourceId: id, detail: { name: t.name, expiresAt } })
  return record
})
