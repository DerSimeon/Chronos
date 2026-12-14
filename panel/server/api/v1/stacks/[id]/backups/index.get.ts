/** Backups of the stack (newest first), which kinds it supports, its limits and filter, and whether an off-site repository is set up. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:read')
  const items = await usePrisma().backup.findMany({ where: { stackId: stack.id }, orderBy: { createdAt: 'desc' } })
  const kinds = []
  for (const k of BACKUP_KINDS) if (await supportsKind(stack, k)) kinds.push(k)
  return { items, kinds, policy: policyOf(stack), offsite: (await usePrisma().offsiteRepo.count()) > 0 }
})
