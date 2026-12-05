/** Adds an extra port to the primary service (host port = container port). Applies on the next Up / Redeploy. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const input = await readValidatedBody(event, extraPortSchema.parse)
  if (!stack.primaryService) throw createError({ statusCode: 409, statusMessage: 'Extra ports need a primary service; publish ports in the compose file instead', data: { code: 'no_primary' } })
  const [a] = await allocatePorts(stack, extraPortRequests([input]), [])
  const db = usePrisma()
  await db.portAllocation.create({ data: { nodeId: stack.nodeId, port: a!.port, protocol: a!.protocol, varKey: '', kind: 'extra', purpose: input.purpose, stackId: stack.id } })
  const updated = await db.stack.findUniqueOrThrow({ where: { id: stack.id }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, { action: 'stack.port.add', resourceType: 'stack', resourceId: stack.id, detail: { port: a!.port, protocol: a!.protocol, purpose: input.purpose } })
  setResponseStatus(event, 201)
  return toStackDto(updated)
})
