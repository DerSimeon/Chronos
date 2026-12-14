import * as z from 'zod'

// No body restores everything, as before. `database`: pg only, just that database (checked against the archive in the job).
const body = z.object({ database: z.string().min(1).max(63).optional() }).optional()

/** Restore: 202 with the JobRun. Files: the stack is stopped, volumes/ swapped, started again if it ran. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:restore')
  const b = await loadBackup(event, stack.id)
  const database = (await readValidatedBody(event, body.parse))?.database
  if (b.status !== 'ok') throw createError({ statusCode: 409, statusMessage: 'Backup is not complete', data: { code: 'not_ready' } })
  if (database !== undefined && b.kind !== 'pg') throw createError({ statusCode: 400, statusMessage: 'Only pg backups can restore a single database', data: { code: 'unsupported' } })
  const job = await startJob(event, stack.id, 'restore', restoreWork(stack, b, database))
  await audit(event, { action: 'backup.restore', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id, kind: b.kind, runId: job.id, ...(database !== undefined && { database }) } })
  setResponseStatus(event, 202)
  return job
})
