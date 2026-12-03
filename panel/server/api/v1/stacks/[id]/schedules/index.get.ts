export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'schedule:read')
  return usePrisma().schedule.findMany({ where: { stackId: stack.id }, orderBy: { createdAt: 'asc' } })
})
