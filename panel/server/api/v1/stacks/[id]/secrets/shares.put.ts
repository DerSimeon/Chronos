import * as z from 'zod'

const body = z.object({
  key: z.string().min(1).max(128),
  stackIds: z.array(z.uuid()).max(200)
})

/** Sets which stacks may use this stack's secret variable `key` in their secret files. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:secrets')
  const { key, stackIds } = await readValidatedBody(event, body.parse)
  if (!stack.vars.some(v => v.key === key && v.secret)) throw createError({ statusCode: 422, statusMessage: `${key} is not a secret variable of this stack`, data: { code: 'invalid_key' } })
  const targets = [...new Set(stackIds)].filter(id => id !== stack.id)
  const db = usePrisma()
  if (await db.stack.count({ where: { id: { in: targets } } }) !== targets.length) throw createError({ statusCode: 422, statusMessage: 'Unknown stack', data: { code: 'invalid_stack' } })
  await db.$transaction([
    db.secretShare.deleteMany({ where: { ownerStackId: stack.id, key } }),
    db.secretShare.createMany({ data: targets.map(targetStackId => ({ ownerStackId: stack.id, key, targetStackId })) })
  ])
  await audit(event, { action: 'stack.secret.share', resourceType: 'stack', resourceId: stack.id, detail: { key, stackIds: targets } })
  return { key, stackIds: targets }
})
