import * as z from 'zod'

const body = z.object({ keys: z.array(z.string()).max(20) })

/**
 * Template port variables that publish no host port (reachable only from the stack's networks). Going internal frees
 * the host port; going public allocates one again (the stored value if free, else any free port). Applies on next up.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  if (!stack.templateSlug) throw createError({ statusCode: 409, statusMessage: 'Stack has no template (remove the port from the compose file instead)', data: { code: 'no_template' } })
  const keys = [...new Set((await readValidatedBody(event, body.parse)).keys)].sort()
  const template = await getTemplate(stack.templateSlug)
  const portVars = template.variables.filter(v => v.type === 'port')
  const notPorts = keys.filter(k => !portVars.some(v => v.key === k))
  if (notPorts.length) throw createError({ statusCode: 422, statusMessage: `Not a port variable: ${notPorts.join(', ')}`, data: { code: 'invalid_values', issues: notPorts.map(k => ({ path: k, message: 'Not a port variable' })) } })

  const goingPublic = portVars.filter(v => stack.internalPorts.includes(v.key) && !keys.includes(v.key))
  const stored = (k: string) => Number(stack.vars.find(v => v.key === k)?.value) || undefined
  // replacing nothing: this stack's other ports count as taken
  const allocations = await allocatePorts(stack, goingPublic.map(v => ({ key: v.key, protocol: v.protocol, requested: stored(v.key), explicit: false })), [])

  const db = usePrisma()
  await db.$transaction([
    db.portAllocation.deleteMany({ where: { stackId: stack.id, kind: 'var', varKey: { in: keys } } }),
    db.portAllocation.createMany({ data: allocations.map(a => ({ nodeId: stack.nodeId, port: a.port, protocol: a.protocol, varKey: a.key, stackId: stack.id })) }),
    ...allocations.map(a => db.stackVar.updateMany({ where: { stackId: stack.id, key: a.key }, data: { value: String(a.port) } })),
    db.stack.update({ where: { id: stack.id }, data: { internalPorts: keys } })
  ])
  const updated = await db.stack.findUniqueOrThrow({ where: { id: stack.id }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, { action: 'stack.ports.internal', resourceType: 'stack', resourceId: stack.id, detail: { internal: keys, published: allocations } })
  return toStackDto(updated)
})
