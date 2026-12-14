/** age public keys that one-time backup download links (create_download_url) encrypt to. Empty = no such links. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { recipients } = await readValidatedBody(event, backupRecipientsSchema.parse)
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { backupRecipients: recipients }, include: { vars: true, ports: true } })
  await audit(event, { action: 'stack.backup_recipients', resourceType: 'stack', resourceId: stack.id, detail: { recipients } })
  return toStackDto(updated)
})
