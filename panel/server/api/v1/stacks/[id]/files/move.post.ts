import * as z from 'zod'

const body = z.object({ from: filePathSchema.min(1), to: filePathSchema.min(1) })

/** Rename or move within the stack's files. Refuses to overwrite. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { from, to } = await readValidatedBody(event, body.parse)
  await fileOp(event, stack.id, 'move', [from, to], () => useNode(stack.nodeId).files.move(stack.slug, from, to))
  await audit(event, { action: 'files.move', resourceType: 'stack', resourceId: stack.id, detail: { from, to } })
  return { from, to }
})
