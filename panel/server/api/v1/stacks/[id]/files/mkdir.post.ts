import * as z from 'zod'

const body = z.object({ path: filePathSchema.min(1), area: z.enum(['volumes', 'staged']).default('volumes') })

export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path, area } = await readValidatedBody(event, body.parse)
  if (area === 'staged') assertStaging(stack)
  await fileOp(event, stack.id, 'mkdir', [path], () => useNode(stack.nodeId).files.mkdir(stack.slug, path, area))
  await audit(event, { action: 'files.mkdir', resourceType: 'stack', resourceId: stack.id, detail: { path, ...(area === 'staged' && { area }) } })
  setResponseStatus(event, 201)
  return { path }
})
