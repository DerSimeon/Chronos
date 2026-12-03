/** Restore: 202 with the JobRun. Files: the stack is stopped, volumes/ swapped, started again if it ran. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:restore')
  const b = await loadBackup(event, stack.id)
  if (b.status !== 'ok') throw createError({ statusCode: 409, statusMessage: 'Backup is not complete', data: { code: 'not_ready' } })
  const job = await startJob(event, stack.id, 'restore', restoreWork(stack, b))
  await audit(event, { action: 'backup.restore', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id, kind: b.kind, runId: job.id } })
  setResponseStatus(event, 202)
  return job
})
