import type { H3Event } from 'h3'

/**
 * One-time download (create_download_url, create_folder_download_url): `curl -fo <file> <url>`. No credentials on the
 * request: the unguessable token is the credential, single use, 15 minutes. Rights are checked again as the token
 * that made the link (revoked or narrowed since = refused). A backup goes out age-encrypted to the stack's
 * recipients, streamed; its plaintext never leaves this way. A folder is a plain tar.gz, packed now. Errors answer as JSON (not under /api), like /uploads.
 */
export default defineEventHandler(async (event) => {
  try {
    return await download(event)
  } catch (e) {
    const err = e as { statusCode?: number, statusMessage?: string, data?: { code?: string } }
    const statusCode = err.statusCode && err.statusCode < 500 ? err.statusCode : 500
    setResponseStatus(event, statusCode)
    return { statusCode, statusMessage: statusCode < 500 ? err.statusMessage : 'Download failed', data: { code: err.data?.code ?? 'download_failed' } }
  }
})

async function download(event: H3Event) {
  const d = claimDownload(getRouterParam(event, 'id') ?? '')
  if (d === 'missing') throw createError({ statusCode: 404, statusMessage: 'No such download link', data: { code: 'not_found' } })
  if (d === 'gone') throw createError({ statusCode: 410, statusMessage: 'Download link already used or expired', data: { code: 'gone' } })
  event.context.principal = await principalFromBearer(d.bearer, true)
  const db = usePrisma()
  if ('folder' in d) {
    await requireScope(event, 'server:files:read', d.stackId)
    const stack = await db.stack.findUnique({ where: { id: d.stackId }, include: { vars: true } })
    if (!stack) throw createError({ statusCode: 404, statusMessage: 'Stack not found', data: { code: 'not_found' } })
    return sendFolder(event, stack, d.folder, 'mcp-url')
  }
  await requireScope(event, 'backup:read', d.stackId)
  const stack = await db.stack.findUnique({ where: { id: d.stackId } })
  const b = await db.backup.findFirst({ where: { id: d.backupId, stackId: d.stackId } })
  if (!stack || !b) throw createError({ statusCode: 404, statusMessage: 'Backup not found', data: { code: 'not_found' } })
  await assertEncryptable(event, stack, b)
  const file = await useNode(stack.nodeId).backups.read(b.path)
  const out = await encryptStream(file.stream, file.size, stack.backupRecipients)
  await audit(event, { action: 'backup.download', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id, via: 'mcp-url', encrypted: true } })
  setResponseHeaders(event, {
    'content-type': 'application/octet-stream',
    'content-length': out.size,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${b.path.split('/').pop()}.age`)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox',
    'cache-control': 'no-store'
  })
  return sendStream(event, out.stream as never)
}
