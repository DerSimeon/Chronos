import * as z from 'zod'

const query = z.object({ dropData: z.enum(['0', '1']).optional() })

/**
 * Drops a login: what it owns goes to the superuser in every database (data stays), its grants go, then the role.
 * Its URL secret, the shares and every secret env using it are removed. With dropData=1 its schema or database
 * goes too, after the role: a failed drop then leaves superuser-owned data that is droppable as a leftover. A schemas
 * login's data (everything it owns in its database) goes before the role, with DROP OWNED BY, which needs the role.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  await requireScope(event, 'database:write', stack.id)
  const name = getRouterParam(event, 'name') ?? ''
  const { dropData } = await getValidatedQuery(event, query.parse)
  if (!PG_NAME.test(name)) throw createError({ statusCode: 400, statusMessage: 'Invalid login name', data: { code: 'invalid_name' } })
  const pg = await requirePgTarget(stack)
  const inv = await pgInventory(stack, pg)
  const role = inv.roles.find(r => r.name === name)
  if (!role) throw createError({ statusCode: 404, statusMessage: 'Login not found', data: { code: 'not_found' } })
  if (role.superuser || name === pg.user) throw createError({ statusCode: 409, statusMessage: 'The superuser cannot be deleted here', data: { code: 'protected' } })
  // Only logins set up like the panel does (own schema or own database): other roles belong to someone else.
  const login = loginsOf(inv, pg.db).find(l => l.name === name)
  const mode = login?.mode
  if (mode === 'other') {
    throw createError({ statusCode: 409, statusMessage: 'This role was not created by Chronos', data: { code: 'protected' } })
  }
  const tenants = dropData === '1' && mode === 'database' ? schemasLoginsIn(inv, pg.db, name) : []
  if (tenants.length) {
    throw createError({ statusCode: 409, statusMessage: `${name} holds the schemas of login ${tenants.join(', ')}: delete those logins first`, data: { code: 'protected' } })
  }
  const key = loginVar(name)
  // Removing the URL secret and other stacks' env from it is a secret change.
  if (stack.vars.some(v => v.key === key)) await requireScope(event, 'stack:secrets', stack.id)
  if (dropData === '1' && login?.mode === 'schemas') {
    await pgRun(stack, pg, dropOwnedSql(name), login.database)
    await audit(event, { action: 'pg.schemas.drop', resourceType: 'stack', resourceId: stack.id, detail: { name, login: name, database: login.database } })
  }
  await pgRun(stack, pg, deleteLoginSql(name, pg.user, inv.databases.filter(d => d.connectable).map(d => d.name)))

  const env = await usePrisma().secretEnv.findMany({ where: { ref: { in: loginRefs(`${stack.slug}/${key}`) } }, select: { stackId: true, name: true } })
  await undoHandOff(stack, name)
  const dropped = dropData === '1' && mode ? mode : null
  await audit(event, { action: 'pg.login.delete', resourceType: 'stack', resourceId: stack.id, detail: { name, envRemoved: env, dropData: !!dropped } })
  // The login is gone either way; a failed drop answers with psql's error and leaves a droppable leftover.
  if (dropped === 'schema' || dropped === 'database') {
    await pgRun(stack, pg, dropped === 'schema' ? dropSchemaSql(name) : dropDatabaseSql(name))
    await audit(event, { action: `pg.${dropped}.drop`, resourceType: 'stack', resourceId: stack.id, detail: { name, login: name } })
  }
  return { name, envRemoved: env.length, dropped }
})
