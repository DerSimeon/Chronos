export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:tokens')
  const id = getRouterParam(event, 'id')!
  const sa = await usePrisma().serviceAccount.delete({ where: { id } }).catch(() => null)
  if (!sa) throw createError({ statusCode: 404, statusMessage: 'Service account not found', data: { code: 'not_found' } })
  await audit(event, { action: 'service_account.delete', resourceType: 'service_account', resourceId: id, detail: { name: sa.name } })
  setResponseStatus(event, 204)
})
