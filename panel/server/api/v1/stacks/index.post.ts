import * as z from 'zod'

const body = z.object({
  name: z.string().trim().min(1).max(64),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Lowercase letters, digits and - only').optional(),
  compose: z.string().min(1),
  vars: varsSchema.default([]),
  unsafe: z.boolean().default(false)
})

export default defineEventHandler(async (event) => {
  await requireScope(event, 'stack:create')
  const input = await readValidatedBody(event, body.parse)
  if (input.unsafe) await requireScope(event, 'stack:unsafe')
  await requireSecretScopeIfNeeded(event, undefined, input.vars)
  const db = usePrisma()

  const slug = input.slug ?? slugify(input.name)
  if (await db.stack.findUnique({ where: { slug } })) {
    throw createError({ statusCode: 409, statusMessage: `Slug "${slug}" is taken`, data: { code: 'conflict' } })
  }
  const vars = mergeVars([], input.vars)
  await validateCompose(composeProject({ slug, vars }), input.compose, input.unsafe)

  const stack = await db.stack.create({
    data: { slug, name: input.name, compose: input.compose, unsafe: input.unsafe, vars: { create: vars } },
    include: { vars: true }
  })
  await useNode(stack.nodeId).writeCompose(slug, input.compose)
  await audit(event, { action: 'stack.create', resourceType: 'stack', resourceId: stack.id, detail: { slug, unsafe: input.unsafe, vars: vars.map(v => v.key) } })
  setResponseStatus(event, 201)
  return toStackDto(stack)
})
