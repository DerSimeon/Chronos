import * as z from 'zod'

const query = z.object({ path: filePathSchema.min(1) })
// ponytail: fixed cap; make it CHRONOS_UPLOAD_MAX if someone needs bigger uploads (world zips).
const MAX_BYTES = 2 * 1024 ** 3

/** Creates or replaces a file with the raw request body (streamed; used by the editor and uploads). */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path } = await getValidatedQuery(event, query.parse)
  const body = getRequestWebStream(event) ?? new Blob([]).stream()
  const bytes = await fileOp(event, stack.id, 'write', [path], () => useNode(stack.nodeId).files.write(stack.slug, path, body, MAX_BYTES))
  await audit(event, { action: 'files.write', resourceType: 'stack', resourceId: stack.id, detail: { path, bytes } })
  return { path, bytes }
})
