export default defineEventHandler(async event => (await loadStack(event, 'stack:read')).vars.map(toVarDto))
