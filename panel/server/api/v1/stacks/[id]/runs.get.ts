export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  return usePrisma().jobRun.findMany({
    where: { stackId: stack.id },
    orderBy: { startedAt: 'desc' },
    take: 50,
    omit: { output: true }
  })
})
