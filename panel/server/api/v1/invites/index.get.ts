/** Invites, newest first: open ones can be revoked, used ones show who joined. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const list = await usePrisma().invite.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { createdBy: { select: { username: true } }, usedBy: { select: { username: true } } }
  })
  return list.map(i => ({
    id: i.id, role: i.role, resourceIds: i.resourceIds, note: i.note, expiresAt: i.expiresAt, usedAt: i.usedAt, createdAt: i.createdAt,
    createdBy: i.createdBy?.username ?? null, usedBy: i.usedBy?.username ?? null
  }))
})
