/** Public: is this invite link usable, and how can the invitee sign up. Reveals nothing else. */
export default defineEventHandler(async (event) => {
  await assertLoginAllowed(event)
  const token = String(getQuery(event).token ?? '')
  const inv = await findOpenInvite(token)
  if (!inv) await loginFailed(event)
  if (!inv) throw createError({ statusCode: 410, statusMessage: 'This invite link is invalid, expired or already used', data: { code: 'invalid_invite' } })
  return { role: inv.role, expiresAt: inv.expiresAt, methods: authMethods() }
})
