/** Revoke. Owner may revoke their own tokens; admin:tokens may revoke any. */
export default defineEventHandler(async (event) => {
  const p = await requirePrincipal(event)
  const id = getRouterParam(event, 'id')!
  const db = usePrisma()
  const t = await db.apiToken.findUnique({ where: { id } })
  if (!t) throw createError({ statusCode: 404, statusMessage: 'Token not found', data: { code: 'not_found' } })
  const own = t.userId !== null && t.userId === p.userId
  if (!own) await requireScope(event, 'admin:tokens')
  if (!t.revokedAt) await db.apiToken.update({ where: { id }, data: { revokedAt: new Date() } })
  await audit(event, { action: 'token.revoke', resourceType: 'api_token', resourceId: id, detail: { name: t.name } })
  setResponseStatus(event, 204)
})
