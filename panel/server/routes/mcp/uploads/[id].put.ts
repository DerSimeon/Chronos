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

  const { bytes, sha256 } = await receiveUpload(event, id, u, getHeader(event, 'authorization')!)
  u.received = { bytes, sha256: sha256.toString('base64url') }
  await audit(event, { action: 'mcp.upload', resourceType: 'stack', resourceId: u.stackId, detail: { path: u.path, bytes, ...(u.area === 'staged' && { area: u.area }) } })
  setResponseStatus(event, 204)
  return null
})
