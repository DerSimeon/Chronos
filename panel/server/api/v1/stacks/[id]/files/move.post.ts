import * as z from 'zod'

const body = z.object({ from: filePathSchema.min(1), to: filePathSchema.min(1), area: z.enum(['volumes', 'staged']).default('volumes') })

/** Rename or move within the stack's files. Refuses to overwrite. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { from, to, area } = await readValidatedBody(event, body.parse)
  if (area === 'staged') assertStaging(stack)
  await fileOp(event, stack.id, 'move', [from, to], () => useNode(stack.nodeId).files.move(stack.slug, from, to, area))
  await audit(event, { action: 'files.move', resourceType: 'stack', resourceId: stack.id, detail: { from, to, ...(area === 'staged' && { area }) } })
  return { from, to }
})
