import type { H3Event } from 'h3'

const OUTPUT_LIMIT = 64 * 1024
// ponytail: in-process lock, one panel process; move to a DB advisory lock if the panel ever runs replicated.
const busy = new Set<string>()
/** Jobs queued behind the current lock holder, per stack (queueJob). */
const waiting = new Map<string, (() => void)[]>()

/** True while a job or lock holder has the stack (runJob / withStackLock would answer 409 busy). */
export function isBusy(stackId: string) {
  return busy.has(stackId)
}

function release(stackId: string) {
  busy.delete(stackId)
  const [next, ...rest] = waiting.get(stackId) ?? []
  if (rest.length) waiting.set(stackId, rest)
  else waiting.delete(stackId)
  next?.()
}

/** Waits until the stack is free, at most `ms`. False = still busy. Holding one stack while waiting for another can't deadlock: the wait ends. */
export async function stackFree(stackId: string, ms: number) {
  for (const until = Date.now() + ms; busy.has(stackId); await new Promise(r => setTimeout(r, 250))) {
    if (Date.now() >= until) return false
  }
  return true
}

/** Returns the exit code. runId is the JobRun's id (for rows that point back to their run). */
export type JobWork = (log: (s: string) => void, runId: string) => Promise<number>
export interface JobOptions {
  stackId: string
  action: string
  actor: { type: string, id?: string, name?: string }
  trigger?: 'manual' | 'schedule'
  scheduleId?: string
  /** What to do when another job holds the stack: throw 409 (requests) or record a skipped run (scheduler). */
  onBusy?: 'throw' | 'skip'
}

/**
 * Starts a long operation for a stack and returns its JobRun immediately (HTTP 202 pattern).
 * One job per stack at a time. Output is flushed to the DB every second while running.
 */
export async function runJob(o: JobOptions, work: JobWork) {
  const db = usePrisma()
  const base = { stackId: o.stackId, action: o.action, trigger: o.trigger ?? 'manual', scheduleId: o.scheduleId, actorType: o.actor.type, actorName: o.actor.name }
  if (busy.has(o.stackId)) {
    if (o.onBusy !== 'skip') throw createError({ statusCode: 409, statusMessage: 'Another operation is running for this stack', data: { code: 'busy' } })
    const now = new Date()
    return db.jobRun.create({ data: { ...base, status: 'skipped', output: 'Skipped: another operation was running for this stack.\n', startedAt: now, finishedAt: now } })
  }
  busy.add(o.stackId)
  const job = await db.jobRun.create({ data: base }).catch((e) => {
    release(o.stackId)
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
      exitCode = await work(log, job.id)
    } catch (e) {
      log(`\n${(e as Error).message}\n`)
    } finally {
      clearInterval(flush)
      release(o.stackId)
      const ok = exitCode === 0
      await db.jobRun.update({ where: { id: job.id }, data: { output, exitCode, status: ok ? 'success' : 'failed', finishedAt: new Date() } }).catch(() => {})
      await audit(null, {
        action: `stack.${o.action}.finish`, result: ok ? 'ok' : 'error', resourceType: 'stack', resourceId: o.stackId,
        actor: o.actor, detail: { runId: job.id, exitCode, scheduleId: o.scheduleId }
      }).catch(() => {})
    }
  })()

  return job
}

/** Runs fn holding the stack's job lock (the one runJob takes): 409 busy while a job or another holder has it. */
export async function withStackLock<T>(stackId: string, fn: () => Promise<T>): Promise<T> {
  if (busy.has(stackId)) throw createError({ statusCode: 409, statusMessage: 'Another operation is running for this stack', data: { code: 'busy' } })
  busy.add(stackId)
  try {
    return await fn()
  } finally {
    release(stackId)
  }
}

/** runJob now, or as soon as the stack's current lock holder is done (before any request can take the lock). */
export function queueJob(o: JobOptions, work: JobWork) {
  if (busy.has(o.stackId)) {
    waiting.set(o.stackId, [...(waiting.get(o.stackId) ?? []), () => queueJob(o, work)])
    return
  }
  runJob(o, work).catch(e => console.error(`[chronos] job ${o.action}:`, (e as Error).message))
}

/** runJob for a request: the actor is the caller, a busy stack is a 409. */
export async function startJob(event: H3Event, stackId: string, action: string, work: JobWork) {
  const p = await requirePrincipal(event)
  return runJob({ stackId, action, actor: { type: p.type, id: p.id, name: p.name } }, work)
}

/** Jobs that were running when the panel stopped can never finish; mark them failed (exitCode stays null). */
export async function failOrphanedJobs() {
  await usePrisma().jobRun.updateMany({
    where: { status: 'running' },
    data: { status: 'failed', finishedAt: new Date() }
  })
}
