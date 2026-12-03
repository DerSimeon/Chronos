/** Host usage plus what running stacks reserve (limits) against the node budget, or the host size without one. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'node:read')
  const [host, running] = await Promise.all([useNode('local').stats(), runningAllocations('local')])
  const allocs = [...running.values()]
  const budget = nodeBudget()
  return {
    ...host,
    allocation: {
      cpus: allocs.reduce((a, l) => a + (l.cpus ?? 0), 0),
      memoryMb: allocs.reduce((a, l) => a + (l.memoryMb ?? 0), 0),
      unlimited: allocs.filter(l => l.cpus === null || l.memoryMb === null).length,
      budget
    }
  }
})
