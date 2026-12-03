/** Removes the off-site settings. The repository and its snapshots stay in the bucket. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:offsite')
  const db = usePrisma()
  await db.$transaction([
    db.offsiteRepo.deleteMany(),
    db.backup.updateMany({ where: { offsiteSnapshot: { not: null } }, data: { offsiteSnapshot: null, offsiteAt: null } })
  ])
  await audit(event, { action: 'offsite.delete' })
  setResponseStatus(event, 204)
})
