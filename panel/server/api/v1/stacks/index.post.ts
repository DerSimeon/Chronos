import * as z from 'zod'
import type { Template } from '../../../utils/templates'

const body = z.object({
  name: z.string().trim().min(1).max(64),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Lowercase letters, digits and - only').optional(),
  /** Raw mode */
  compose: z.string().min(1).optional(),
  vars: varsSchema.default([]),
  unsafe: z.boolean().default(false),
  /** Template mode: slug + form values */
  template: z.string().optional(),
  values: z.record(z.string(), z.unknown()).default({})
}).refine(b => !!b.compose !== !!b.template, 'Give either compose or template')

export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'stack:create')
  const input = await readValidatedBody(event, body.parse)
  if (input.unsafe) await requireScope(event, 'stack:unsafe')
  const db = usePrisma()

  const slug = input.slug ?? slugify(input.name)
  if (await db.stack.findUnique({ where: { slug } })) {
    throw createError({ statusCode: 409, statusMessage: `Slug "${slug}" is taken`, data: { code: 'conflict' } })
  }
  const nodeId = 'local'

  let compose: string
  let vars: { key: string, value: string, secret: boolean }[]
  let allocations: { key: string, port: number, protocol: string }[] = []
  let template: Template | undefined
  if (input.template) {
    template = await getTemplate(input.template)
    compose = template.compose
    ;({ vars, allocations } = await buildTemplateVars(template, input.values, { slug, nodeId }))
    if (template.variables.some(v => v.type === 'secret')) await requireScope(event, 'stack:secrets')
  } else {
    await requireSecretScopeIfNeeded(event, undefined, input.vars)
    compose = input.compose!
    vars = mergeVars([], input.vars)
  }
  await validateCompose(composeProject({ slug, vars }), compose, input.unsafe)

  const stack = await db.stack.create({
    data: {
      slug, name: input.name, nodeId, compose, unsafe: input.unsafe,
      templateSlug: template?.slug, primaryService: template?.primaryService,
      vars: { create: vars },
      ports: { create: allocations.map(a => ({ nodeId, port: a.port, protocol: a.protocol, varKey: a.key })) }
    },
    include: { vars: true, ports: true }
  })
  await useNode(nodeId).writeCompose(slug, compose, stackOverride(stack))
  // A user limited to some stacks keeps access to the stacks they create (tokens keep their fixed list).
  if (p.type === 'user' && p.resourceIds.length) await db.user.update({ where: { id: p.id }, data: { resourceIds: { push: stack.id } } })
  await audit(event, {
    action: 'stack.create', resourceType: 'stack', resourceId: stack.id,
    detail: { slug, template: template?.slug, unsafe: input.unsafe, vars: vars.map(v => v.key), ports: allocations }
  })
  setResponseStatus(event, 201)
  return toStackDto(stack)
})
