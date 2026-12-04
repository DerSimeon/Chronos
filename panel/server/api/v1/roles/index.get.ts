/** All roles with their scopes (admin: always every scope) and how many users hold each. Any signed-in principal: the Roles tab shows them to everyone. */
export default defineEventHandler(async (event) => {
  await requirePrincipal(event)
  const roles = await usePrisma().role.findMany({ include: { _count: { select: { users: true } } }, orderBy: [{ builtin: 'desc' }, { name: 'asc' }] })
  return roles.map(toRoleDto)
})
