/** Every schedule the caller can see, with its stack's name, soonest first. Writes stay per stack. */
export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'schedule:read')
  const rows = await usePrisma().schedule.findMany({
    where: p.resourceIds.length ? { stackId: { in: p.resourceIds } } : undefined,
    include: { stack: { select: { name: true } } },
    orderBy: [{ nextRunAt: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }]
  })
  return rows.map(({ stack, ...s }) => ({ ...s, stackName: stack.name }))
})
