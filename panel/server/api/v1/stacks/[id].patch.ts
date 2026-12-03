import * as z from 'zod'

const body = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  compose: z.string().min(1).optional(),
  unsafe: z.boolean().optional()
})

export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const input = await readValidatedBody(event, body.parse)
  if (input.unsafe !== undefined && input.unsafe !== stack.unsafe) await requireScope(event, 'stack:unsafe', stack.id)

  if (input.compose !== undefined && stack.templateSlug) {
    throw createError({ statusCode: 409, statusMessage: 'Eject the stack from its template to edit compose', data: { code: 'template_stack' } })
  }
  const compose = input.compose ?? stack.compose
  const unsafe = input.unsafe ?? stack.unsafe
  // Turning unsafe off re-checks the current file too.
  if (input.compose !== undefined || (stack.unsafe && !unsafe)) await validateCompose(composeProject(stack), compose, unsafe)

  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { name: input.name, compose, unsafe }, include: { vars: true } })
  if (input.compose !== undefined) await useNode(stack.nodeId).writeCompose(stack.slug, compose, stackOverride({ ...stack, compose }))
  await audit(event, {
    action: 'stack.update', resourceType: 'stack', resourceId: stack.id,
    detail: { name: input.name, composeChanged: input.compose !== undefined, unsafe: input.unsafe }
  })
  return toStackDto(updated)
})
