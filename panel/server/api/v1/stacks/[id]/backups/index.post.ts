import * as z from 'zod'

const body = z.object({ kind: z.enum(BACKUP_KINDS), offsite: z.boolean().optional() })

/** Manual backup: 202 with the JobRun; the Backup row appears when the job starts. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:create')
  const { kind, offsite } = await readValidatedBody(event, body.parse)
  if (!(await supportsKind(stack, kind))) throw createError({ statusCode: 400, statusMessage: 'This stack has no database to dump', data: { code: 'unsupported' } })
  const refusal = await backupLimitRefusal(stack, kind)
  if (refusal) throw createError({ statusCode: 409, statusMessage: refusal, data: { code: 'backup_limit' } })
  const job = await startJob(event, stack.id, `backup_${kind}`, backupWork(stack, kind, { offsite }))
  await audit(event, { action: 'backup.create', resourceType: 'stack', resourceId: stack.id, detail: { kind, offsite: !!offsite, runId: job.id } })
  setResponseStatus(event, 202)
  return job
})
