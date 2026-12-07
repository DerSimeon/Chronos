export default defineEventHandler(async event => (await loadStack(event, 'stack:read')).vars.filter(v => !isDbVar(v)).map(toVarDto))
