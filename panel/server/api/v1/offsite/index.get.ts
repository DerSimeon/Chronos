/** The off-site repository settings, without secrets. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:offsite')
  const r = await usePrisma().offsiteRepo.findUnique({ where: { id: 'default' } })
  return r ? { configured: true, repository: r.repository, accessKeyId: r.accessKeyId, region: r.region, updatedAt: r.updatedAt } : { configured: false }
})
