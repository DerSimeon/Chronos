import * as z from 'zod'

const body = z.object({ access: queryAccessSchema.nullable() })

/**
 * Which role and database query_database may use on this stack; null switches queries off. Refused unless Chronos can
 * log in as that role and it is a plain one (no superuser, no role-level rights, no memberships). Needs the rights to
 * manage the database's logins, so holders of database:query can't widen their own access.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  await requireScope(event, 'database:write', stack.id)
  const { access } = await readValidatedBody(event, body.parse)
  if (access) {
    const pg = await requirePgTarget(stack)
    if (access.role === pg.user) throw createError({ statusCode: 409, statusMessage: `Role ${pg.user} is a superuser`, data: { code: 'query_role' } })
    await runPgQuery(stack, access)
  }
  await usePrisma().stack.update({ where: { id: stack.id }, data: { queryAccess: access ?? {} } })
  await audit(event, { action: 'pg.query.access', resourceType: 'stack', resourceId: stack.id, detail: { from: queryAccessOf(stack), to: access } })
  return { access }
})
