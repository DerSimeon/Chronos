import type { H3Event } from 'h3'
import type { StagedPlan } from './staged-rules'

/** Staged-deploy helpers. Refuses staged operations on a stack with staging off. */
export function assertStaging(stack: { staging: boolean }): void {
  if (!stack.staging) throw createError({ statusCode: 409, statusMessage: 'Staging is off for this stack', data: { code: 'staging_disabled' } })
}

export type StagedStack = Parameters<typeof composeProject>[0] & Parameters<typeof renderSecretFiles>[0] & BackupStack & { staging: boolean }

// Conflicts count too: a start must refuse them, not skip past them.
const pending = (p: StagedPlan) => p.replace.length > 0 || p.remove.length > 0 || p.conflicts.length > 0

/** The plan when staging is on and files (or conflicts) wait in staged/, else null. */
async function stagedPlan(stack: StagedStack) {
  if (!stack.staging) return null
  const plan = await useNode(stack.nodeId).staged.check(stack.slug)
  return pending(plan) ? plan : null
}

export async function hasStaged(stack: StagedStack): Promise<boolean> {
  return !!(await stagedPlan(stack))
}

/**
 * Before the stop: refuses when a bind source of the stack's compose shows the containers staged/ (or the whole
 * stack dir), goes through a symlink (prepareBinds), or when an orphan container of the project runs (`compose stop`
 * would leave it running). Returns the normalized config.
 */
async function assertSafeToApply(stack: StagedStack) {
  const node = useNode(stack.nodeId)
  const cfg = await node.composeConfig(composeProject(stack), stack.compose)
  const dir = node.stackDir(stack.slug)
  if (!cfg.ok) throw createError({ statusCode: 502, statusMessage: 'docker compose config failed', data: { code: 'compose_failed', output: cfg.error } })
  if (bindSources(cfg.config).some(src => exposesStaged(dir, src))) {
    throw createError({ statusCode: 409, statusMessage: 'Staged files are not applied: a bind mount may expose the staging area to the containers', data: { code: 'staged_exposed' } })
  }
  const services = (cfg.config as { services?: Record<string, unknown> }).services ?? {}
  const orphan = (await node.projectContainers()).find(c => c.project === `chr-${stack.slug}` && c.state === 'running' && !Object.hasOwn(services, c.service))
  if (orphan) {
    throw createError({ statusCode: 409, statusMessage: `Staged files cannot be applied: orphan container ${orphan.service} is running; run Up to remove it`, data: { code: 'staged_conflict' } })
  }
  await prepareBinds(stack, cfg.config)
  return cfg.config
}

/** What can refuse a start, checked while the stack still runs (409). Returns the staged plan (null = nothing staged) and, with one, the config. */
export async function assertStartable(stack: StagedStack) {
  const plan = await stagedPlan(stack)
  if (!plan) {
    await prepareBinds(stack)
    return { plan, config: undefined }
  }
  if (plan.conflicts.length) {
    throw createError({ statusCode: 409, statusMessage: 'Staged files cannot be applied: ' + plan.conflicts.join('; '), data: { code: 'staged_conflict' } })
  }
  return { plan, config: await assertSafeToApply(stack) }
}

/** Starts the stack as it was before the stop: the old containers, or a normal start when there are none. */
async function startAgain(stack: StagedStack, log: (s: string) => void, start: (vars: Record<string, string>, stopped: boolean) => Promise<number>) {
  const vars = await renderSecretFiles(stack, log).catch((e) => {
    log(`secrets: ${(e as Error).message}\n`)
    return {}
  })
  log('$ docker compose start\n')
  const r = await useNode(stack.nodeId).compose(composeProject(stack), ['start'], log)
  if (r.exitCode !== 0) await start(vars, true)
}

/**
 * Runs `start` with staged files applied: check → compose stop → apply → prepareBinds → renderSecretFiles →
 * start(vars, true). Files in volumes/ change only here, with the stack stopped. Empty/disabled staging:
 * prepareBinds → renderSecretFiles → start(vars, false). Returns start's exit code (or stop's, if stop fails).
 * A failed apply throws and leaves the stack stopped; what was applied stays applied, the rest stays staged.
 *
 * `restartRun` (the job's id) marks a restart or redeploy: with restart backups on and due, the stack is stopped and
 * backed up before anything staged is applied. A failed backup applies nothing, starts the old state and returns 1.
 */
export async function startWithStaged(stack: StagedStack, log: (s: string) => void,
  start: (vars: Record<string, string>, stopped: boolean) => Promise<number>, o: { event?: H3Event, restartRun?: string } = {}): Promise<number> {
  const { event } = o
  const { plan, config } = await assertStartable(stack)
  const due = o.restartRun ? await dueRestartBackup(stack, log) : null
  if (!plan && !due) return start(await renderSecretFiles(stack, log), false)

  const node = useNode(stack.nodeId)
  let vars: Record<string, string> = {}
  if (due) {
    vars = await renderSecretFiles(stack, log) // a bad secret fails here, with the server still up
    if (due.pgStackId) await stackFree(due.pgStackId, 30_000) // better to wait now than stopped
  }
  log('$ docker compose stop\n')
  const stop = await node.compose(composeProject(stack), ['stop'], log)
  if (stop.exitCode !== 0) return stop.exitCode

  const backup = due && restartBackup(stack, due, log, o.restartRun!)
  try {
    await backup?.take()
  } catch (e) {
    const error = (e as Error).message
    log(`BACKUP FAILED: ${error}\n${plan ? 'Staged files are not applied. ' : ''}Starting the stack again as it was.\n`)
    await startAgain(stack, log, start)
    backup?.finish()
    await audit(event ?? null, { action: 'backup.restart', result: 'error', resourceType: 'stack', resourceId: stack.id, actor: event ? undefined : { type: 'system' }, detail: { runId: o.restartRun, error } })
    return 1
  }
  if (plan) {
    const entry = { action: 'stack.staged.apply', resourceType: 'stack', resourceId: stack.id, actor: event ? undefined : { type: 'system' },
      detail: { replaced: plan.replace.map(f => f.path), deleted: plan.remove } }
    try {
      await node.staged.apply(stack.slug, plan, log)
    } catch (e) {
      log(`Applying staged files failed, the stack stays stopped: ${(e as Error).message}\n`)
      await audit(event ?? null, { ...entry, result: 'error' })
      throw e
    }
    await audit(event ?? null, { ...entry, result: 'ok' })
    // Again with the stack stopped: no container of it can swap a component between this check and the mount.
    await prepareBinds(stack, config)
    vars = await renderSecretFiles(stack, log)
  }
  const code = await start(vars, true)
  backup?.finish()
  return code
}
