export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const provider = getRouterParam(event, 'provider')!
  const db = usePrisma()
  const u = await db.user.findUniqueOrThrow({ where: { id: p.id }, include: { identities: true } })
  const rest = u.identities.filter(i => i.provider !== provider).map(i => i.provider)
  if (!hasUsableLogin(u, rest)) {
    throw createError({ statusCode: 409, statusMessage: 'This would leave you without a way to log in. Set a password first.', data: { code: 'last_login_method' } })
  }
  const { count } = await db.userIdentity.deleteMany({ where: { userId: p.id, provider } })
  if (!count) throw createError({ statusCode: 404, statusMessage: 'Not linked', data: { code: 'not_found' } })
  await audit(event, { action: `auth.${provider}.unlink`, resourceType: 'user', resourceId: p.id })
  setResponseStatus(event, 204)
})
