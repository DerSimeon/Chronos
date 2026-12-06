import * as z from 'zod'

const body = z.object({ networks: z.array(z.string().regex(NETWORK_NAME)).max(20) })

/** Shared networks the stack's services join. Joining reaches the other stacks on it, so this needs network:write too. Applies on next up. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  await requireScope(event, 'network:write')
  const networks = [...new Set((await readValidatedBody(event, body.parse)).networks)].sort()
  const db = usePrisma()
  await assertNetworksExist(networks)
  for (const n of networks) await useNode(stack.nodeId).networks.ensure(dockerNetwork(n))

  const updated = await db.stack.update({ where: { id: stack.id }, data: { networks }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, {
    action: 'stack.networks.update', resourceType: 'stack', resourceId: stack.id,
    detail: { networks, added: networks.filter(n => !stack.networks.includes(n)), removed: stack.networks.filter(n => !networks.includes(n)) }
  })
  return toStackDto(updated)
})
