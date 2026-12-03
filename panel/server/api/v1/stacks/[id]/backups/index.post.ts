import * as z from 'zod'

const body = z.object({ kind: z.enum(BACKUP_KINDS) })

/** Manual backup: 202 with the JobRun; the Backup row appears when the job starts. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:create')
  const { kind } = await readValidatedBody(event, body.parse)
  if (!(await supportsKind(stack, kind))) throw createError({ statusCode: 400, statusMessage: 'This stack has no database to dump', data: { code: 'unsupported' } })
  const job = await startJob(event, stack.id, `backup_${kind}`, backupWork(stack, kind))
  await audit(event, { action: 'backup.create', resourceType: 'stack', resourceId: stack.id, detail: { kind, runId: job.id } })
  setResponseStatus(event, 202)
  return job
})
