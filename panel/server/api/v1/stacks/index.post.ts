import * as z from 'zod'
import type { Template } from '../../../utils/templates'
import type { PortKind } from '../../../utils/ports'

const body = z.object({
  name: z.string().trim().min(1).max(64),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Lowercase letters, digits and - only').optional(),
  /** Raw mode */
  compose: z.string().min(1).optional(),
  vars: varsSchema.default([]),
  unsafe: z.boolean().default(false),
  /** Template mode: slug + form values */
  template: z.string().optional(),
  values: z.record(z.string(), z.unknown()).default({}),
  /** Extra ports on the primary service (host = container port); port left out = any free one. */
  extraPorts: extraPortsSchema.default([])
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
  let allocations: { key: string, port: number, protocol: string, kind: PortKind, purpose?: string }[] = []
  let template: Template | undefined
  if (input.template) {
    template = await getTemplate(input.template)
    compose = template.compose
    const built = await buildTemplateVars(template, input.values, { slug, nodeId })
    vars = built.vars
    allocations = built.allocations.map(a => ({ ...a, kind: 'var' }))
    if (template.variables.some(v => v.type === 'secret')) await requireScope(event, 'stack:secrets')
    if (input.extraPorts.length) {
      const extras = await allocatePorts({ slug, nodeId }, extraPortRequests(input.extraPorts), [], allocations)
      allocations.push(...extras.map((a, i) => ({ ...a, kind: 'extra' as const, purpose: input.extraPorts[i]!.purpose })))
    }
  } else {
    if (input.extraPorts.length) throw createError({ statusCode: 422, statusMessage: 'Extra ports need a template stack; publish ports in the compose file instead', data: { code: 'no_primary' } })
    await requireSecretScopeIfNeeded(event, undefined, input.vars)
    compose = input.compose!
    vars = mergeVars([], input.vars)
  }
  const config = await validateCompose(composeProject({ slug, vars }), compose, input.unsafe)
  if (!template) allocations = (await composeAllocations({ slug, nodeId }, config)).map(a => ({ ...a, kind: 'compose' }))

  const stack = await db.stack.create({
    data: {
      slug, name: input.name, nodeId, compose, unsafe: input.unsafe,
      templateSlug: template?.slug, primaryService: template?.primaryService,
      vars: { create: vars },
      ports: { create: allocations.map(a => ({ nodeId, port: a.port, protocol: a.protocol, varKey: a.key, kind: a.kind, purpose: a.purpose ?? '' })) }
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
