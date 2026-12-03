import * as z from 'zod'

const query = z.object({ path: filePathSchema.min(1) })

/** Deletes a file, symlink or directory (recursively). */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path } = await getValidatedQuery(event, query.parse)
  await fileOp(event, stack.id, 'delete', [path], () => useNode(stack.nodeId).files.remove(stack.slug, path))
  await audit(event, { action: 'files.delete', resourceType: 'stack', resourceId: stack.id, detail: { path } })
  setResponseStatus(event, 204)
})
