/**
 * One-time link to the backup, age-encrypted to the stack's recipients (create_download_url). Only for API tokens
 * and agents: the download re-checks every right with the same token. In the panel, download the backup directly.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:read')
  const b = await loadBackup(event, stack.id)
  await assertEncryptable(event, stack, b)
  const bearer = getHeader(event, 'authorization')
  if (!bearer?.startsWith('Bearer ')) throw createError({ statusCode: 400, statusMessage: 'Download links are for API tokens and agents; download the backup in the panel instead', data: { code: 'token_required' } })
  const { token, expiresAt } = issueDownload({ stackId: stack.id, backupId: b.id, bearer })
  await audit(event, { action: 'backup.download_url', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id } })
  return {
    url: `${publicUrl()}/downloads/${token}`,
    expiresAt,
    sizeBytes: b.sizeBytes,
    sha256Plain: b.sha256,
    encrypted: true,
    filename: `${b.path.split('/').pop()}.age`
  }
})
