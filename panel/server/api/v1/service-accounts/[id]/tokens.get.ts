export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:tokens')
  return usePrisma().apiToken.findMany({
    where: { serviceAccountId: getRouterParam(event, 'id')! },
    select: tokenSelect,
    orderBy: { createdAt: 'desc' }
  })
})
