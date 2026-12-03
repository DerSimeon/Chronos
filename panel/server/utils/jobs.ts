import type { H3Event } from 'h3'

const OUTPUT_LIMIT = 64 * 1024
// ponytail: in-process lock, one panel process; move to a DB advisory lock if the panel ever runs replicated.
const busy = new Set<string>()

/**
 * Starts a long operation for a stack and returns its JobRun immediately (HTTP 202 pattern).
 * One job per stack at a time. Output is flushed to the DB every second while running.
 */
export async function startJob(event: H3Event, stackId: string, action: string, work: (log: (s: string) => void) => Promise<number>) {
  if (busy.has(stackId)) throw createError({ statusCode: 409, statusMessage: 'Another operation is running for this stack', data: { code: 'busy' } })
  busy.add(stackId)
  const p = await requirePrincipal(event)
  const db = usePrisma()
  const job = await db.jobRun.create({ data: { stackId, action, actorType: p.type, actorName: p.name } }).catch((e) => {
    busy.delete(stackId)
    throw e
  })

  let output = ''
  let dirty = false
  const log = (s: string) => {
    output = (output + s).slice(-OUTPUT_LIMIT)
    dirty = true
  }
  const flush = setInterval(() => {
    if (!dirty) return
    dirty = false
    db.jobRun.update({ where: { id: job.id }, data: { output } }).catch(() => {})
  }, 1000)

  void (async () => {
    let exitCode = 1
    try {
      exitCode = await work(log)
    } catch (e) {
      log(`\n${(e as Error).message}\n`)
    } finally {
      clearInterval(flush)
      busy.delete(stackId)
      const ok = exitCode === 0
      await db.jobRun.update({ where: { id: job.id }, data: { output, exitCode, status: ok ? 'success' : 'failed', finishedAt: new Date() } }).catch(() => {})
      await audit(null, {
        action: `stack.${action}.finish`, result: ok ? 'ok' : 'error', resourceType: 'stack', resourceId: stackId,
        actor: { type: p.type, id: p.id, name: p.name }, detail: { runId: job.id, exitCode }
      }).catch(() => {})
    }
  })()

  return job
}

/** Jobs that were running when the panel stopped can never finish; mark them failed (exitCode stays null). */
export async function failOrphanedJobs() {
  await usePrisma().jobRun.updateMany({
    where: { status: 'running' },
    data: { status: 'failed', finishedAt: new Date() }
  })
}
