/** Drops a database no Chronos login owns (restored or made by hand), with everything in it; open sessions are ended. Rules in dropIssue. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  await requireScope(event, 'database:write', stack.id)
  const name = getRouterParam(event, 'name', { decode: true }) ?? ''
  if (!name || name.length > 63 || /[\0-\x1f]/.test(name)) throw createError({ statusCode: 400, statusMessage: 'Invalid name', data: { code: 'invalid_name' } })
  const pg = await requirePgTarget(stack)
  const issue = dropIssue('database', name, await pgInventory(stack, pg), pg.db)
  if (issue) throw createError({ statusCode: issue.code === 'not_found' ? 404 : 409, statusMessage: issue.message, data: { code: issue.code } })
  await pgRun(stack, pg, dropDatabaseSql(name))
  await audit(event, { action: 'pg.database.drop', resourceType: 'stack', resourceId: stack.id, detail: { name } })
  return { name }
})
