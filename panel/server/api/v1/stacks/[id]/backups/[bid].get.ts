/** Download. Always an attachment of a non-renderable type. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:read')
  const b = await loadBackup(event, stack.id)
  // A pg backup holds every database and the logins' password hashes: database access, not just backup:read.
  if (b.kind === 'pg') await requireScope(event, 'database:read', stack.id)
  if (b.status !== 'ok') throw createError({ statusCode: 409, statusMessage: 'Backup is not complete', data: { code: 'not_ready' } })
  assertLocalFile(b)
  const file = await useNode(stack.nodeId).backups.read(b.path)
  await audit(event, { action: 'backup.download', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id } })
  setResponseHeaders(event, {
    'content-type': 'application/octet-stream',
    'content-length': file.size,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(b.path.split('/').pop()!)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox'
  })
  return sendStream(event, file.stream as never)
})
