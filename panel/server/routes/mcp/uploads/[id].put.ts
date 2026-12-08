import { createHash } from 'node:crypto'

/**
 * Out-of-band upload target of the MCP files extension (see server/utils/mcp-files.ts). The client PUTs the raw bytes
 * with its MCP bearer (credentials: include). One write per target, only by the principal it was issued to, never more
 * than the declared size. The bytes go through files/chunk (path guard, scope, stack access) into a hidden temp file;
 * the retried upload_file call checks size and digest and renames it into place.
 */
export default defineEventHandler(async (event) => {
  const p = await requirePrincipal(event)
  const id = getRouterParam(event, 'id')!
  const u = p.type === 'token' ? claimTarget(id, p.id) : 'forbidden'
  if (u === 'missing') throw createError({ statusCode: 404, statusMessage: 'No such upload target, or it expired', data: { code: 'not_found' } })
  if (u === 'forbidden') {
    await audit(event, { action: 'access.denied', result: 'denied', detail: { path: '/mcp/uploads' } })
    throw createError({ statusCode: 403, statusMessage: 'Upload target belongs to another sign-in', data: { code: 'forbidden' } })
  }
  if (u === 'used') throw createError({ statusCode: 409, statusMessage: 'Upload target already written', data: { code: 'conflict' } })

  if (Number(getHeader(event, 'content-length') ?? 0) > u.size) {
    u.received = 'failed'
    throw createError({ statusCode: 413, statusMessage: 'Larger than the declared size', data: { code: 'too_large' } })
  }
  const hash = createHash('sha256')
  let bytes = 0
  const body = (getRequestWebStream(event) ?? new Blob([]).stream()).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(c, ctl) {
      bytes += c.length
      if (bytes > u.size) throw new Error('Larger than the declared size')
      hash.update(c)
      ctl.enqueue(c)
    }
  }))
  try {
    await $fetch(`/api/v1/stacks/${u.stackId}/files/chunk`, {
      method: 'PUT',
      query: { path: u.path, area: u.area, upload: id, offset: 0, last: '0' },
      body,
      duplex: 'half',
      headers: { 'authorization': getHeader(event, 'authorization')!, 'content-type': 'application/octet-stream', [MCP_INTERNAL_HEADER]: MCP_INTERNAL_KEY, [MCP_IP_HEADER]: clientIp(event) }
    } as never)
    if (bytes !== u.size) throw createError({ statusCode: 400, statusMessage: `Got ${bytes} bytes, declared ${u.size}`, data: { code: 'size_mismatch' } })
  } catch (e) {
    u.received = 'failed'
    // Drop what was written before the failure (too many bytes, aborted transfer).
    await $fetch(`/api/v1/stacks/${u.stackId}/files`, { method: 'DELETE', query: { path: chunkTemp(u.path, id), area: u.area }, headers: { authorization: getHeader(event, 'authorization')!, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_KEY, [MCP_IP_HEADER]: clientIp(event) } }).catch(() => {})
    const err = e as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string } }
    throw createError({ statusCode: err.statusCode && err.statusCode < 500 ? err.statusCode : 400, statusMessage: err.data?.statusMessage ?? err.statusMessage ?? 'Upload failed', data: { code: 'upload_failed' } })
  }
  u.received = { bytes, sha256: hash.digest('base64url') }
  await audit(event, { action: 'mcp.upload', resourceType: 'stack', resourceId: u.stackId, detail: { path: u.path, bytes, ...(u.area === 'staged' && { area: u.area }) } })
  setResponseStatus(event, 204)
  return null
})
