import type { H3Event } from 'h3'
import { Cron } from 'croner'
import * as z from 'zod'

export const SCHEDULE_ACTIONS = ['restart', 'command', 'redeploy', 'backup_files', 'backup_pg'] as const
type ScheduleAction = typeof SCHEDULE_ACTIONS[number]

/** Saving a schedule must not grant more than its author has: each action needs the scope doing it by hand needs. */
export const ACTION_SCOPE: Record<ScheduleAction, Scope> = { restart: 'server:power', command: 'server:console', redeploy: 'stack:deploy', backup_files: 'backup:create', backup_pg: 'backup:create' }

export const scheduleBody = z.object({
  name: z.string().trim().min(1).max(80),
  cron: z.string().trim().min(1).max(100),
  tz: z.string().trim().min(1).max(64).default('UTC'),
  action: z.enum(SCHEDULE_ACTIONS),
  params: z.object({
    service: z.string().min(1).max(100).optional(),
    // Typed into the console, same rule as POST .../console.
    command: z.string().min(1).max(1000).regex(/^[^\p{Cc}]+$/u, 'Single line, no control characters').optional(),
    /** Backup actions: prune this schedule's older backups after each run. */
    retention: retentionSchema.optional(),
    /** Backup actions: also send each backup to the off-site repository. */
    offsite: z.boolean().optional()
  }).default({}),
  enabled: z.boolean().default(true)
}).superRefine((s, ctx) => {
  const problem = cronProblem(s.cron, s.tz)
  if (problem) ctx.addIssue({ code: 'custom', path: ['cron'], message: problem })
  if (s.action === 'command' && !s.params.command) ctx.addIssue({ code: 'custom', path: ['params', 'command'], message: 'Command is required' })
})
export type ScheduleBody = z.infer<typeof scheduleBody>

const timers = new Map<string, Cron>()

/** (Re)loads one schedule into the scheduler and stores its next fire time. Gone or disabled = no timer. */
export async function syncSchedule(id: string) {
  timers.get(id)?.stop()
  timers.delete(id)
  const db = usePrisma()
  const s = await db.schedule.findUnique({ where: { id } })
  if (!s) return
  let nextRunAt: Date | null = null
  if (s.enabled && !cronProblem(s.cron, s.tz)) {
    // protect: a slow run of this schedule never overlaps itself; other jobs on the stack are the mutex's business.
    const timer = new Cron(s.cron, { timezone: s.tz, protect: true }, async () => {
      await fireSchedule(id, 'schedule').catch(e => console.error(`[chronos] schedule ${id}:`, (e as Error).message))
    })
    timers.set(id, timer)
    nextRunAt = timer.nextRun()
  }
  await db.schedule.update({ where: { id }, data: { nextRunAt } })
}

/** Boot: load every schedule. Runs missed while the panel was down are not caught up, only logged. */
export async function startScheduler() {
  const db = usePrisma()
  const all = await db.schedule.findMany({ select: { id: true, name: true, stackId: true, enabled: true, nextRunAt: true } })
  const now = new Date()
  for (const s of all) {
    if (s.enabled && s.nextRunAt && s.nextRunAt < now) {
      await audit(null, { action: 'schedule.missed', result: 'error', actor: { type: 'scheduler', id: s.id, name: s.name }, resourceType: 'stack', resourceId: s.stackId, detail: { scheduleId: s.id, due: s.nextRunAt } })
    }
    await syncSchedule(s.id)
  }
  return all.length
}

export function stopScheduler() {
  for (const t of timers.values()) t.stop()
  timers.clear()
}

/**
 * Runs a schedule's action as a job. Timer fires record a `skipped` run when the stack is busy;
 * run-now from a request (actor given) gets a 409 instead, like the other actions.
 */
export async function fireSchedule(id: string, trigger: 'schedule' | 'manual', actor?: JobOptions['actor']) {
  const db = usePrisma()
  const s = await db.schedule.findUnique({ where: { id }, include: { stack: { include: { vars: true, ports: true } } } })
  if (!s || (trigger === 'schedule' && !s.enabled)) {
    // Deleted (or its stack was) or disabled since the timer was set.
    timers.get(id)?.stop()
    timers.delete(id)
    return null
  }
  await db.schedule.update({ where: { id }, data: { lastRunAt: new Date(), nextRunAt: timers.get(id)?.nextRun() ?? null } })
  const params = s.params as ScheduleBody['params']
  const job = await runJob({
    stackId: s.stackId, action: s.action, trigger, scheduleId: s.id,
    actor: actor ?? { type: 'scheduler', id: s.id, name: s.name },
    onBusy: trigger === 'schedule' ? 'skip' : 'throw'
  }, await scheduleWork(s.stack, s.action as ScheduleAction, params, s.id))
  if (trigger === 'schedule') {
    await audit(null, { action: 'schedule.fire', actor: { type: 'scheduler', id: s.id, name: s.name }, resourceType: 'stack', resourceId: s.stackId, detail: { scheduleId: s.id, runId: job.id, status: job.status } })
  }
  return job
}

type Stack = Parameters<typeof deployWork>[0] & { id: string, primaryService: string | null, templateSlug: string | null, backupPolicy: unknown }

async function scheduleWork(stack: Stack, action: ScheduleAction, params: ScheduleBody['params'], scheduleId: string): Promise<JobWork> {
  const node = useNode(stack.nodeId)
  const service = params.service ?? stack.primaryService ?? undefined
  if (action === 'redeploy') {
    // A refused deploy (over budget) still shows up as a failed run, not just a server log line.
    return deployWork(stack, 'redeploy').catch((e: Error): JobWork => async (log) => {
      log(`${e.message}\n`)
      return 1
    })
  }
  if (action === 'backup_files' || action === 'backup_pg') {
    const kind = action === 'backup_files' ? 'files' : 'pg'
    if (!(await supportsKind(stack, kind))) {
      return async (log) => {
        log('This stack has no database to dump.\n')
        return 1
      }
    }
    return backupWork(stack, kind, { scheduleId, retention: params.retention, offsite: params.offsite })
  }
  if (action === 'restart') {
    const args = ['restart', ...(params.service ? [params.service] : [])]
    const run = async (log: (s: string) => void, a: string[]) => {
      log(`$ docker compose ${a.join(' ')}\n`)
      return (await node.compose(composeProject(stack), a, log)).exitCode
    }
    // Staged files apply on whole-stack restarts and restarts of the primary service (they target the shared volumes/).
    if (!params.service || params.service === stack.primaryService) {
      return (log, runId) => startWithStaged(stack, log, (_vars, stopped) => run(log, stopped ? ['start'] : args), { restartRun: runId })
    }
    return async (log) => {
      await prepareBinds(stack)
      await renderSecretFiles(stack, log)
      return run(log, args)
    }
  }
  return async (log) => {
    if (!service) throw new Error('No service to send the command to (set one or give the stack a primary service).')
    log(`[${service}] > ${params.command}\n`)
    await node.sendInput(stack.slug, service, params.command!)
    return 0
  }
}

/** A schedule of this stack from the :sid param, else 404. */
export async function loadSchedule(event: H3Event, stackId: string) {
  const sid = getRouterParam(event, 'sid')!
  const s = z.uuid().safeParse(sid).success ? await usePrisma().schedule.findFirst({ where: { id: sid, stackId } }) : null
  if (!s) throw createError({ statusCode: 404, statusMessage: 'Schedule not found', data: { code: 'not_found' } })
  return s
}
