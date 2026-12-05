import * as z from 'zod'

/** Removes an extra port (?protocol=tcp|udp). Template and compose ports change through their settings / the compose file. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { port } = await getValidatedRouterParams(event, z.object({ port: z.coerce.number().int().min(1).max(65535) }).parse)
  const { protocol } = await getValidatedQuery(event, z.object({ protocol: z.enum(['tcp', 'udp']).default('tcp') }).parse)
  const db = usePrisma()
  const r = await db.portAllocation.deleteMany({ where: { stackId: stack.id, kind: 'extra', port, protocol } })
  if (!r.count) throw createError({ statusCode: 404, statusMessage: 'No such extra port', data: { code: 'not_found' } })
  const updated = await db.stack.findUniqueOrThrow({ where: { id: stack.id }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, { action: 'stack.port.remove', resourceType: 'stack', resourceId: stack.id, detail: { port, protocol } })
  return toStackDto(updated)
})
