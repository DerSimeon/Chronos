export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:users')
  const id = getRouterParam(event, 'id')!
  if (p.userId === id) throw createError({ statusCode: 409, statusMessage: 'Cannot delete yourself', data: { code: 'conflict' } })
  const db = usePrisma()
  const user = await db.user.findUnique({ where: { id } })
  if (!user) throw createError({ statusCode: 404, statusMessage: 'User not found', data: { code: 'not_found' } })
  await assertCanManageUser(event, p, user)
  if (user.role === 'admin') await assertNotLastAdmin(id)
  await db.user.delete({ where: { id } })
  await audit(event, { action: 'user.delete', resourceType: 'user', resourceId: id, detail: { username: user.username } })
  setResponseStatus(event, 204)
})
