export default defineEventHandler(async (event) => {
  await requireScope(event, 'template:read')
  return getTemplate(getRouterParam(event, 'slug')!)
})
