import * as z from 'zod'

const query = z.object({ path: filePathSchema.min(1), area: z.enum(['volumes', 'staged']).default('volumes') })

/** Deletes a file, symlink or directory (recursively). */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path, area } = await getValidatedQuery(event, query.parse)
  if (area === 'staged') assertStaging(stack)
  await fileOp(event, stack.id, 'delete', [path], () => useNode(stack.nodeId).files.remove(stack.slug, path, area))
  await audit(event, { action: 'files.delete', resourceType: 'stack', resourceId: stack.id, detail: { path, ...(area === 'staged' && { area }) } })
  setResponseStatus(event, 204)
})
