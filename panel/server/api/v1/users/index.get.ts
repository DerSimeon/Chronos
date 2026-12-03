export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  return usePrisma().user.findMany({ select: userSelect, orderBy: { createdAt: 'asc' } })
})
