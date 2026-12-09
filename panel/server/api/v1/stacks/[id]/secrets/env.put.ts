import * as z from 'zod'

const body = z.object({
  env: z.array(z.object({ name: z.string().min(1).max(128), ref: z.string().min(1).max(180) })).max(50)
    .refine(e => new Set(e.map(x => x.name)).size === e.length, 'Duplicate names')
})

/**
 * Env vars of the primary service filled from a secret (own or shared with this stack) on Up. stack:secrets:
 * this is what puts a shared value into this stack's container. Applies on the next Up.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:secrets')
  const { env } = await readValidatedBody(event, body.parse)
  const custom = stack.primaryService ? envOf(stack)[stack.primaryService] ?? {} : {}
  const issues = env.flatMap((e, i) => {
    const issue = secretEnvNameIssue(e.name, stack.vars.map(v => v.key), e.ref === `${stack.slug}/${e.name}`)
      ?? (Object.hasOwn(custom, e.name) ? 'Already set as custom env' : null)
      ?? (parseSecretRef(e.ref) ? null : 'Reference must be <stack>/<VAR> or <stack>/<VAR>#password')
    return issue ? [{ path: `env.${i}`, message: `${e.name}: ${issue}` }] : []
  })
  if (issues.length) throw createError({ statusCode: 422, statusMessage: issues[0]!.message, data: { code: 'invalid_env', issues } })
  if (env.length && !stack.primaryService) throw createError({ statusCode: 409, statusMessage: 'Secret env needs a primary service', data: { code: 'no_primary' } })
  // 409 now rather than on the next Up when a reference isn't this stack's own secret or shared with it.
  await assertSecretRefsUsable(stack, env.map(e => parseSecretRef(e.ref)!))
  const db = usePrisma()
  await db.$transaction([
    db.secretEnv.deleteMany({ where: { stackId: stack.id } }),
    db.secretEnv.createMany({ data: env.map(e => ({ stackId: stack.id, name: e.name, ref: e.ref })) })
  ])
  await audit(event, { action: 'stack.secret.env', resourceType: 'stack', resourceId: stack.id, detail: { env } })
  return { env }
})
