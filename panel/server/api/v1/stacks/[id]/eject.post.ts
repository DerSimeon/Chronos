/** Detaches a stack from its template: compose and variables become directly editable. One-way. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  if (!stack.templateSlug) throw createError({ statusCode: 409, statusMessage: 'Stack is not template-based', data: { code: 'no_template' } })
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { templateSlug: null }, include: { vars: true, ports: true } })
  await audit(event, { action: 'stack.eject', resourceType: 'stack', resourceId: stack.id, detail: { template: stack.templateSlug } })
  return toStackDto(updated)
})
