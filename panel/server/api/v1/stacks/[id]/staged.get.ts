/** What waits in staged/ for the next restart: files to replace, files to delete, and conflicts that would refuse a start. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:read')
  assertStaging(stack)
  const plan = await useNode(stack.nodeId).staged.check(stack.slug)
  const files = [
    ...plan.replace.map(f => ({ path: f.path, action: 'replace' as const })),
    ...plan.remove.map(path => ({ path, action: 'delete' as const }))
  ]
  return { count: files.length, files, conflicts: plan.conflicts }
})
