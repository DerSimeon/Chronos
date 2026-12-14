/**
 * The stack's backup limits (per kind, delete the oldest or stop) and files filter. backup:delete, since a lower
 * limit removes backups on the next run.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:delete')
  const policy = await readValidatedBody(event, backupPolicySchema.parse)
  await usePrisma().stack.update({ where: { id: stack.id }, data: { backupPolicy: policy } })
  await audit(event, { action: 'backup.policy', resourceType: 'stack', resourceId: stack.id, detail: policy })
  return policy
})
