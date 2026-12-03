export default defineEventHandler(async (event) => {
  await requireScope(event, 'node:read')
  return useNode('local').stats()
})
