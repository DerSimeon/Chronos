/** Revokes an open invite (deletes it). Used invites stay as a record of who joined. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const id = getRouterParam(event, 'id')!
  const r = await usePrisma().invite.deleteMany({ where: { id, usedAt: null } })
  if (!r.count) throw createError({ statusCode: 404, statusMessage: 'No open invite with that id', data: { code: 'not_found' } })
  await audit(event, { action: 'invite.revoke', resourceType: 'invite', resourceId: id })
  setResponseStatus(event, 204)
})
