import * as z from 'zod'

const query = z.object({ path: filePathSchema.min(1) })

/**
 * Raw file download. Always an attachment with a non-renderable type: files come from game servers and users,
 * and serving e.g. an .html file inline on the panel's origin would be stored XSS.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:read')
  const { path } = await getValidatedQuery(event, query.parse)
  const file = await fileOp(event, stack.id, 'read', [path], () => useNode(stack.nodeId).files.read(stack.slug, path))
  const name = path.split('/').pop()!
  setResponseHeaders(event, {
    'content-type': 'application/octet-stream',
    'content-length': file.size,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox'
  })
  return sendStream(event, file.stream as never)
})
