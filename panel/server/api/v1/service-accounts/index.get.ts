export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:tokens')
  const rows = await usePrisma().serviceAccount.findMany({
    orderBy: { createdAt: 'asc' },
    include: { _count: { select: { tokens: { where: { revokedAt: null } } } }, createdBy: { select: { username: true } } }
  })
  return rows.map(({ _count, createdBy, ...sa }) => ({ ...sa, activeTokens: _count.tokens, createdBy: createdBy?.username ?? null }))
})
