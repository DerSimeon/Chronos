import * as z from 'zod'

const body = z.object({
  secrets: z.array(varSchema.pick({ key: true, value: true })).max(50)
    .refine(s => new Set(s.map(x => x.key)).size === s.length, 'Duplicate keys')
})

/**
 * Template stacks: secrets beyond the template's variables, each injected as an env var of the same name on the
 * primary service (a secret env entry `<slug>/<KEY>`). Replaces the list; a value left out keeps the stored one.
 * Shareable and usable in secret files like any secret var. Applies on the next Up.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:secrets')
  if (!stack.templateSlug) throw createError({ statusCode: 409, statusMessage: 'Stack has no template (add secret variables instead)', data: { code: 'no_template' } })
  if (!stack.primaryService) throw createError({ statusCode: 409, statusMessage: 'Secret env needs a primary service', data: { code: 'no_primary' } })
  const { secrets } = await readValidatedBody(event, body.parse)
  const template = await getTemplate(stack.templateSlug)
  const db = usePrisma()
  const env = await db.secretEnv.findMany({ where: { stackId: stack.id } })
  const templateKeys = new Set(template.variables.map(v => v.key))
  const customEnv = envOf(stack)[stack.primaryService] ?? {}
  const issues = secrets.flatMap((s, i) => {
    const issue = (templateKeys.has(s.key) ? 'Already a template variable' : null)
      ?? secretEnvNameIssue(s.key, [])
      ?? (Object.hasOwn(customEnv, s.key) ? 'Already set as custom env' : null)
      ?? (env.some(e => e.name === s.key && e.ref !== `${stack.slug}/${s.key}`) ? 'Already used as secret env' : null)
    return issue ? [{ path: `secrets.${i}.key`, message: `${s.key}: ${issue}` }] : []
  })
  if (issues.length) throw createError({ statusCode: 422, statusMessage: issues[0]!.message, data: { code: 'invalid_secrets', issues } })

  const old = customSecrets(template, stack.vars)
  const next = mergeVars(old, secrets.map(s => ({ ...s, secret: true })))
  const removed = old.map(v => v.key).filter(k => !next.some(v => v.key === k))
  await db.$transaction([
    db.stackVar.deleteMany({ where: { stackId: stack.id, key: { in: old.map(v => v.key) } } }),
    db.stackVar.createMany({ data: next.map(v => ({ key: v.key, value: v.value, secret: true, stackId: stack.id })) }),
    // Any of this stack's env still pointing at a removed secret would fail the next Up.
    db.secretEnv.deleteMany({ where: { stackId: stack.id, ref: { in: removed.flatMap(k => [`${stack.slug}/${k}`, `${stack.slug}/${k}#password`]) } } }),
    db.secretEnv.createMany({ data: next.map(v => ({ stackId: stack.id, name: v.key, ref: `${stack.slug}/${v.key}` })), skipDuplicates: true })
  ])
  await pruneSecretShares(stack.id, [...stack.vars.filter(v => !old.includes(v)), ...next])
  await audit(event, { action: 'stack.secret.custom', resourceType: 'stack', resourceId: stack.id, detail: { keys: next.map(v => v.key), removed } })
  return { keys: next.map(v => v.key) }
})
