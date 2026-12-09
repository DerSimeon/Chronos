import * as z from 'zod'

const body = z.record(z.string(), z.unknown())

/**
 * Template stacks: update settings through the template's form. Ports are re-allocated, and the compose is
 * refreshed from the template (template stacks can't edit it), so template updates reach the stack. Takes effect on next up.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  if (!stack.templateSlug) throw createError({ statusCode: 409, statusMessage: 'Stack has no template (edit variables instead)', data: { code: 'no_template' } })
  const values = await readValidatedBody(event, body.parse)
  const template = await getTemplate(stack.templateSlug)
  const secretKeys = template.variables.filter(v => v.type === 'secret').map(v => v.key)
  if (secretKeys.some(k => values[k] !== undefined && values[k] !== '')) await requireScope(event, 'stack:secrets', stack.id)

  const { vars, allocations } = await buildTemplateVars(template, values, stack, stack.vars, stack.internalPorts)
  const compose = templateCompose(template, vars)
  await validateCompose(composeProject({ slug: stack.slug, vars }), compose, stack.unsafe)

  const db = usePrisma()
  await db.$transaction([
    db.stack.update({ where: { id: stack.id }, data: { compose } }),
    db.stackVar.deleteMany({ where: { stackId: stack.id } }),
    db.stackVar.createMany({ data: vars.map(v => ({ ...v, stackId: stack.id })) }),
    db.portAllocation.deleteMany({ where: { stackId: stack.id, kind: 'var' } }), // extra ports stay
    db.portAllocation.createMany({ data: allocations.map(a => ({ nodeId: stack.nodeId, port: a.port, protocol: a.protocol, varKey: a.key, stackId: stack.id })) })
  ])
  await pruneSecretShares(stack.id, vars)
  await audit(event, { action: 'stack.values.update', resourceType: 'stack', resourceId: stack.id, detail: { keys: Object.keys(values), ports: allocations, composeUpdated: compose !== stack.compose } })
  const updated = await db.stack.findUniqueOrThrow({ where: { id: stack.id }, include: { vars: true, ports: true } })
  return toStackDto(updated)
})
