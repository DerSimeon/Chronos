/** Sends an existing backup to the off-site repository: 202 with the JobRun. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:create')
  const b = await loadBackup(event, stack.id)
  if (b.status !== 'ok') throw createError({ statusCode: 409, statusMessage: 'Backup is not complete', data: { code: 'not_ready' } })
  if (!(await usePrisma().offsiteRepo.count())) throw createError({ statusCode: 409, statusMessage: 'No off-site repository is set up', data: { code: 'offsite_missing' } })
  const job = await startJob(event, stack.id, 'backup_offsite', async (log) => {
    await pushOffsite(stack.nodeId, b, stack.slug, log)
    return 0
  })
  await audit(event, { action: 'backup.offsite', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id, runId: job.id } })
  setResponseStatus(event, 202)
  return job
})
