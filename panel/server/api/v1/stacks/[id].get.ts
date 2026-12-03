export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  const ports = await usePrisma().portAllocation.findMany({ where: { stackId: stack.id } })
  return toStackDto({ ...stack, ports })
})
