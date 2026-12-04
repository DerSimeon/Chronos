import * as z from 'zod'

const body = z.object({ description: z.string().trim().max(200).optional(), scopes: roleScopesSchema.optional() })

/** Description and scopes. admin is locked (always every scope); other built-ins can be changed. */
export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:users')
  const input = await readValidatedBody(event, body.parse)
  const role = await findRole(getRouterParam(event, 'name')!)
  if (role.name === 'admin' && input.scopes) {
    throw createError({ statusCode: 409, statusMessage: 'The admin role always has every scope', data: { code: 'role_locked' } })
  }
  // Changing a role changes what its users may do: only within what the editor holds, added or removed.
  if (input.scopes) await assertCanGrant(event, p, [...new Set([...input.scopes, ...role.scopes])])
  const r = await usePrisma().role.update({ where: { name: role.name }, data: input, include: { _count: { select: { users: true } } } })
  await audit(event, { action: 'role.update', resourceType: 'role', resourceId: r.name, detail: { ...input, before: role.scopes } })
  return toRoleDto(r)
})
