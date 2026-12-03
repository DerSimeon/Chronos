export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'stack:read')
  const stacks = await usePrisma().stack.findMany({
    where: p.resourceIds.length ? { id: { in: p.resourceIds } } : undefined,
    orderBy: { name: 'asc' }
  })
  return stacks.map(toStackDto)
})
