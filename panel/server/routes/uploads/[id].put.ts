import type { H3Event } from 'h3'

/**
 * Pre-signed upload URL (create_upload_url, for MCP clients without the files extension): `curl -T file <url>`.
 * No credentials on the request: the unguessable id is the credential, single use, 15 minutes, at most the declared
 * size. Access is not decided here: the bytes go through files/chunk with the bearer of the MCP request that issued
 * the URL (kept in memory), so scope, stack access, path guard and token revocation are checked as for any upload.
 * Errors answer as JSON whatever the client accepts (this is not under /api), so curl --fail-with-body shows why.
 */
export default defineEventHandler(async (event) => {
  try {
    return await upload(event)
  } catch (e) {
    const err = e as { statusCode?: number, statusMessage?: string, data?: { code?: string } }
    const statusCode = err.statusCode && err.statusCode < 500 ? err.statusCode : 500
    setResponseStatus(event, statusCode)
    return { statusCode, statusMessage: statusCode < 500 ? err.statusMessage : 'Upload failed', data: { code: err.data?.code ?? 'upload_failed' } }
  }
})

async function upload(event: H3Event) {
  const id = getRouterParam(event, 'id') ?? ''
  const u = claimTarget(id, null)
  if (u === 'missing' || u === 'forbidden') throw createError({ statusCode: 404, statusMessage: 'No such upload URL, or it expired', data: { code: 'not_found' } })
  if (u === 'used') throw createError({ statusCode: 409, statusMessage: 'Upload URL already used', data: { code: 'conflict' } })
  const bearer = u.bearer!
  try {
    const { bytes, sha256 } = await receiveUpload(event, id, u, bearer)
    if (u.sha256Hex && sha256.toString('hex') !== u.sha256Hex) {
      await discardUpload(id, u, bearer, event)
      throw createError({ statusCode: 422, statusMessage: 'sha256 mismatch: the uploaded bytes differ from the file', data: { code: 'digest_mismatch' } })
    }
    await $fetch(`/api/v1/stacks/${u.stackId}/files/chunk`, {
      method: 'PUT',
      query: { path: u.path, area: u.area, upload: id, offset: u.size, last: '1' },
      body: new Uint8Array(0),
      headers: { 'authorization': bearer, 'content-type': 'application/octet-stream', [MCP_INTERNAL_HEADER]: MCP_INTERNAL_KEY, [MCP_IP_HEADER]: clientIp(event) }
    }).catch(async (e: { statusCode?: number, data?: { statusMessage?: string } }) => {
      // Token revoked or expired mid-transfer, path is a directory, ...: never leave the hidden temp file behind.
      await discardUpload(id, u, bearer, event)
      throw createError({ statusCode: e.statusCode && e.statusCode < 500 ? e.statusCode : 400, statusMessage: e.data?.statusMessage ?? 'Could not finish the upload', data: { code: 'upload_failed' } })
    })
    await audit(event, { action: 'mcp.upload', resourceType: 'stack', resourceId: u.stackId, detail: { path: u.path, bytes, via: 'url', ...(u.area === 'staged' && { area: u.area }) } })
    return { bytes, path: u.path }
  } finally {
    dropUpload(id)
  }
}
