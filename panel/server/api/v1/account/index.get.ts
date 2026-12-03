/** The logged-in user's own account: login methods and linked identities. */
export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const u = await usePrisma().user.findUniqueOrThrow({
    where: { id: p.id },
    include: { identities: { select: { provider: true, subject: true, displayName: true, lastLoginAt: true, createdAt: true } } }
  })
  return { id: u.id, username: u.username, displayName: u.displayName, locale: u.locale, role: u.role, hasPassword: !!u.passwordHash, identities: u.identities, methods: authMethods() }
})
