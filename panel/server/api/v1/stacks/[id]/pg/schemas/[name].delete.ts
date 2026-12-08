/** Drops a schema of the stack's main database that no Chronos login owns, with everything in it. Rules in dropIssue. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  await requireScope(event, 'database:write', stack.id)
  const name = getRouterParam(event, 'name', { decode: true }) ?? ''
  if (!name || name.length > 63 || /[\0-\x1f]/.test(name)) throw createError({ statusCode: 400, statusMessage: 'Invalid name', data: { code: 'invalid_name' } })
  const pg = await requirePgTarget(stack)
  const issue = dropIssue('schema', name, await pgInventory(stack, pg), pg.db)
  if (issue) throw createError({ statusCode: issue.code === 'not_found' ? 404 : 409, statusMessage: issue.message, data: { code: issue.code } })
  await pgRun(stack, pg, dropSchemaSql(name))
  await audit(event, { action: 'pg.schema.drop', resourceType: 'stack', resourceId: stack.id, detail: { name } })
  return { name }
})
