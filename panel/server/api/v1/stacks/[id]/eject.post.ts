/** Detaches a stack from its template: compose and variables become directly editable. One-way. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  if (!stack.templateSlug) throw createError({ statusCode: 409, statusMessage: 'Stack is not template-based', data: { code: 'no_template' } })
  // Internal ports only exist for template stacks: their entries leave the compose text instead.
  const compose = composeWithoutInternalPorts(stack)
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { templateSlug: null, compose, internalPorts: [] }, include: { vars: true, ports: true } })
  if (stack.internalPorts.length) await useNode(stack.nodeId).writeCompose(stack.slug, compose, stackOverride(updated))
  await audit(event, { action: 'stack.eject', resourceType: 'stack', resourceId: stack.id, detail: { template: stack.templateSlug, removedInternalPorts: stack.internalPorts } })
  return toStackDto(updated)
})
