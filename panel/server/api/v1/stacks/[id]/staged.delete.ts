import * as z from 'zod'

const query = z.object({ path: filePathSchema.min(1).optional() })

/**
 * Discards everything in staged/, or with ?path= one staged file or folder plus its .del marker (404 if neither).
 * Allowed with staging off too, so a stale area can always be cleared.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path } = await getValidatedQuery(event, query.parse)
  const node = useNode(stack.nodeId)
  if (path) {
    await withStackLock(stack.id, () => fileOp(event, stack.id, 'staged.remove', [path], () => node.staged.remove(stack.slug, path)))
    await audit(event, { action: 'stack.staged.remove', resourceType: 'stack', resourceId: stack.id, detail: { path } })
  } else {
    await withStackLock(stack.id, () => node.staged.clear(stack.slug))
    await audit(event, { action: 'stack.staged.discard', resourceType: 'stack', resourceId: stack.id })
  }
  setResponseStatus(event, 204)
})
