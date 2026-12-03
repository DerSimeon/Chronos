export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  return usePrisma().apiToken.findMany({ where: { userId: p.userId! }, select: tokenSelect, orderBy: { createdAt: 'desc' } })
})
