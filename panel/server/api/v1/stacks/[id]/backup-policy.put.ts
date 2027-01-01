import { isDeepStrictEqual } from 'node:util'

/**
 * The stack's backup limits (per kind, delete the oldest or stop), files filter, restart backups and off-site
 * retention. backup:delete, since a lower limit removes backups on the next run. Dumping another stack's database on
 * restarts also needs backup:create there, whenever those settings change.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:delete')
  const policy = await readValidatedBody(event, backupPolicySchema.parse)
  const pgStackId = policy.restart?.pgStackId
  if (pgStackId && !isDeepStrictEqual(policy.restart, policyOf(stack).restart)) {
    await requireScope(event, 'backup:create', pgStackId)
    const pg = pgStackId === stack.id ? null : await usePrisma().stack.findUnique({ where: { id: pgStackId }, include: { vars: true } })
    if (!pg || !(await supportsKind(pg, 'pg'))) throw createError({ statusCode: 422, statusMessage: 'The database stack must be another stack with a Postgres database', data: { code: 'invalid_target' } })
  }
  await usePrisma().stack.update({ where: { id: stack.id }, data: { backupPolicy: policy } })
  await audit(event, { action: 'backup.policy', resourceType: 'stack', resourceId: stack.id, detail: policy })
  return policy
})
