export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:tokens')
  const sa = await usePrisma().serviceAccount.findUnique({ where: { id: getRouterParam(event, 'id')! } })
  if (!sa) throw createError({ statusCode: 404, statusMessage: 'Service account not found', data: { code: 'not_found' } })
  return sa
})
