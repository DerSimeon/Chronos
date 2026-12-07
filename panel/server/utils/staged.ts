import type { H3Event } from 'h3'
import { BindDenied, PathDenied } from '../node/driver'
import type { StagedPlan } from './staged-rules'

/** Staged-deploy helpers. Refuses staged operations on a stack with staging off. */
export function assertStaging(stack: { staging: boolean }): void {
  if (!stack.staging) throw createError({ statusCode: 409, statusMessage: 'Staging is off for this stack', data: { code: 'staging_disabled' } })
}

export type StagedStack = Parameters<typeof composeProject>[0] & Parameters<typeof renderSecretFiles>[0] & { staging: boolean }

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

type BindStack = Parameters<typeof composeProject>[0] & { nodeId: string, compose: string }

/**
 * Creates missing bind sources of the stack (ensureBindDirs, never through links); a link in one is 409 bind_link,
 * missing permission 409 bind_denied.
 * Every Chronos start runs this first. Without `config` it runs `docker compose config`; if that fails it checks
 * nothing, since compose refuses to start on the same error.
 */
export async function prepareBinds(stack: BindStack, config?: unknown): Promise<void> {
  const node = useNode(stack.nodeId)
  if (config === undefined) {
    const cfg = await node.composeConfig(composeProject(stack), stack.compose)
    if (!cfg.ok) return
    config = cfg.config
  }
  try {
    await node.ensureBindDirs(stack.slug, bindSources(config))
  } catch (e) {
    if (e instanceof PathDenied) throw createError({ statusCode: 409, statusMessage: `Bind mount ${e.message} goes through a symbolic link`, data: { code: 'bind_link' } })
    if (e instanceof BindDenied) throw createError({ statusCode: 409, statusMessage: `The panel may not open bind mount ${e.message}; check folder permissions`, data: { code: 'bind_denied' } })
    throw e
  }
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

/**
 * Runs `start` with staged files applied: check → compose stop → apply → prepareBinds → renderSecretFiles →
 * start(vars, true). Files in volumes/ change only here, with the stack stopped. Empty/disabled staging:
 * prepareBinds → renderSecretFiles → start(vars, false). Returns start's exit code (or stop's, if stop fails).
 * A failed apply throws and leaves the stack stopped; what was applied stays applied, the rest stays staged.
 */
export async function startWithStaged(stack: StagedStack, log: (s: string) => void,
  start: (vars: Record<string, string>, stopped: boolean) => Promise<number>, event?: H3Event): Promise<number> {
  const plan = await stagedPlan(stack)
  if (plan) {
    if (plan.conflicts.length) {
      throw createError({ statusCode: 409, statusMessage: 'Staged files cannot be applied: ' + plan.conflicts.join('; '), data: { code: 'staged_conflict' } })
    }
    const config = await assertSafeToApply(stack)
    const node = useNode(stack.nodeId)
    log('$ docker compose stop\n')
    const stop = await node.compose(composeProject(stack), ['stop'], log)
    if (stop.exitCode !== 0) return stop.exitCode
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
  } else {
    await prepareBinds(stack)
  }
  return start(await renderSecretFiles(stack, log), !!plan)
}
