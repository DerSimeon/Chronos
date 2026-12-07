/** Discards everything in staged/. Allowed with staging off too, so a stale area can always be cleared. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  await withStackLock(stack.id, () => useNode(stack.nodeId).staged.clear(stack.slug))
  await audit(event, { action: 'stack.staged.discard', resourceType: 'stack', resourceId: stack.id })
  setResponseStatus(event, 204)
})
