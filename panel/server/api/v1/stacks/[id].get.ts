export default defineEventHandler(async (event) => {
  return toStackDto(await loadStack(event, 'stack:read'))
})
