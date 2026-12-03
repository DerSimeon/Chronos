import * as z from 'zod'

const body = z.object({ path: filePathSchema.min(1) })

export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path } = await readValidatedBody(event, body.parse)
  await fileOp(event, stack.id, 'mkdir', [path], () => useNode(stack.nodeId).files.mkdir(stack.slug, path))
  await audit(event, { action: 'files.mkdir', resourceType: 'stack', resourceId: stack.id, detail: { path } })
  setResponseStatus(event, 201)
  return { path }
})
