import * as z from 'zod'

const query = z.object({ path: filePathSchema.default('') })

/** Lists a directory under the stack's volumes/. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:read')
  const { path } = await getValidatedQuery(event, query.parse)
  return fileOp(event, stack.id, 'list', [path], () => useNode(stack.nodeId).files.list(stack.slug, path))
})
