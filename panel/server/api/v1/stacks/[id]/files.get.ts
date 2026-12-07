import * as z from 'zod'

const query = z.object({ path: filePathSchema.default(''), area: z.enum(['volumes', 'staged']).default('volumes') })

/** Lists a directory under the stack's volumes/. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:read')
  const { path, area } = await getValidatedQuery(event, query.parse)
  if (area === 'staged') assertStaging(stack)
  return fileOp(event, stack.id, 'list', [path], () => useNode(stack.nodeId).files.list(stack.slug, path, area))
})
