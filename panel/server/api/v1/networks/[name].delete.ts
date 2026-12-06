/** Only an empty network goes: detach its stacks first (and redeploy them, so no container is left on it). */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'network:write')
  const name = getRouterParam(event, 'name')!
  const db = usePrisma()
  if (!await db.network.findUnique({ where: { name } })) throw createError({ statusCode: 404, statusMessage: 'Network not found', data: { code: 'not_found' } })
  const members = await db.stack.count({ where: { networks: { has: name } } })
  if (members) throw createError({ statusCode: 409, statusMessage: `${members} stack(s) still use this network`, data: { code: 'network_in_use' } })
  if (await useNode().networks.remove(dockerNetwork(name)) === 'in_use') {
    throw createError({ statusCode: 409, statusMessage: 'Containers are still attached; redeploy the stacks that left this network', data: { code: 'network_in_use' } })
  }
  await db.network.delete({ where: { name } })
  await audit(event, { action: 'network.delete', resourceType: 'network', resourceId: name })
  return { ok: true }
})
