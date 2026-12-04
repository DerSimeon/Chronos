/** Custom roles only, and only when no user or open invite uses them. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const role = await findRole(getRouterParam(event, 'name')!)
  if (role.builtin) throw createError({ statusCode: 409, statusMessage: 'Built-in roles can\'t be deleted', data: { code: 'role_locked' } })
  if (role._count.users || role._count.invites) {
    throw createError({ statusCode: 409, statusMessage: 'Role is still assigned to users or open invites', data: { code: 'role_in_use' } })
  }
  const db = usePrisma()
  await db.invite.deleteMany({ where: { role: role.name } }) // used invites only (open ones block above)
  await db.role.delete({ where: { name: role.name } })
  await audit(event, { action: 'role.delete', resourceType: 'role', resourceId: role.name })
  setResponseStatus(event, 204)
})
