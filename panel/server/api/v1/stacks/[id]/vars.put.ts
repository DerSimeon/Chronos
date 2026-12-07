/** Replaces all variables. Secrets sent without a value keep their stored value. Takes effect on next up/redeploy. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  if (stack.templateSlug) throw createError({ statusCode: 409, statusMessage: 'Template stacks are configured through their settings', data: { code: 'template_stack' } })
  const input = await readValidatedBody(event, varsSchema.parse)
  await requireSecretScopeIfNeeded(event, stack.id, input, stack.vars)
  const vars = mergeVars(stack.vars, input)
  if (!stack.unsafe) await validateCompose(composeProject({ slug: stack.slug, vars }), stack.compose, false)

  const db = usePrisma()
  await db.$transaction([
    db.stackVar.deleteMany({ where: { stackId: stack.id } }),
    db.stackVar.createMany({ data: vars.map(v => ({ ...v, stackId: stack.id })) })
  ])
  await pruneSecretShares(stack.id, vars)
  await audit(event, { action: 'stack.vars.update', resourceType: 'stack', resourceId: stack.id, detail: { keys: vars.map(v => v.key) } })
  return vars.filter(v => !isDbVar(v)).map(toVarDto)
})
