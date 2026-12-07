import * as z from 'zod'

const query = z.object({
  path: filePathSchema.min(1),
  area: z.enum(['volumes', 'staged']).default('volumes'),
  /** Client-chosen id of this upload (a UUID); names the temp file, so two uploads of one path don't mix. */
  upload: z.string().regex(/^[\w-]{8,64}$/),
  offset: z.coerce.number().int().min(0),
  last: z.enum(['0', '1']).default('0')
})
const MAX_BYTES = 2 * 1024 ** 3 // same cap as files/content

/**
 * One piece of a chunked upload (raw body), for files larger than a proxy in front of the panel accepts in one request
 * (Cloudflare: 100 MB). A wrong offset is 409 upload_offset with the size already there, so the client can resume.
 * Audited once, with the last piece.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path, area, upload, offset, last } = await getValidatedQuery(event, query.parse)
  if (area === 'staged') assertStaging(stack)
  const body = getRequestWebStream(event) ?? new Blob([]).stream()
  const write = () => useNode(stack.nodeId).files.writeChunk(stack.slug, path, upload, offset, body, last === '1', MAX_BYTES, area)
  const bytes = await fileOp(event, stack.id, 'write', [path], write).catch((e: NodeJS.ErrnoException & { size?: number }) => {
    if (e.code !== 'EOFFSET') throw e
    throw createError({ statusCode: 409, statusMessage: e.message, data: { code: 'upload_offset', size: e.size } })
  })
  if (last === '1') await audit(event, { action: 'files.write', resourceType: 'stack', resourceId: stack.id, detail: { path, bytes, chunked: true, ...(area === 'staged' && { area }) } })
  return { path, bytes, done: last === '1' }
})
