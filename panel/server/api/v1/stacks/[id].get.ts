export default defineEventHandler(async event => toStackDto(await loadStack(event, 'stack:read')))
