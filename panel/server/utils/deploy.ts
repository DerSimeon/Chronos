import { BindDenied, PathDenied } from '../node/driver'

export const DEPLOY_STEPS: Record<string, string[][]> = {
  up: [['up', '--detach', '--remove-orphans']],
  down: [['down', '--remove-orphans']],
  pull: [['pull']],
  redeploy: [['pull'], ['up', '--detach', '--remove-orphans', '--force-recreate']]
}

type DeployStack = StagedStack & Parameters<typeof assertBudget>[0] & Parameters<typeof stackOverride>[0]

/** Prepares the stack on disk and returns the job work for a compose action (up | down | pull | redeploy). */
export async function deployWork(stack: DeployStack, action: string): Promise<JobWork> {
  const steps = DEPLOY_STEPS[action]!
  const project = composeProject(stack)
  const node = useNode(stack.nodeId)
  if (action === 'up' || action === 'redeploy') await assertBudget(stack)
  // The file on disk could be stale or missing (e.g. restored DB); always deploy what the DB says.
  await node.writeCompose(stack.slug, stack.compose, stackOverride(stack))
  if (action === 'up' || action === 'redeploy') {
    const cfg = await node.composeConfig(project, stack.compose)
    if (cfg.ok) await prepareBinds(stack, cfg.config)
    // external in the override: compose refuses to start if one was removed outside the panel
    for (const n of stack.networks) await node.networks.ensure(dockerNetwork(n))
  }
  return async (log, runId) => {
    if (action === 'up' || action === 'redeploy') {
      const up = steps.at(-1)!
      if (action === 'redeploy') {
        log(`$ docker compose ${steps[0]!.join(' ')}\n`)
        const r = await node.compose(project, steps[0]!, log)
        if (r.exitCode !== 0) return r.exitCode
      }
      // Secret env reaches compose only as child env (the override names the vars without values).
      const runUp = async (vars: Record<string, string>) => {
        Object.assign(project.vars, vars)
        log(`$ docker compose ${up.join(' ')}\n`)
        return (await node.compose(project, up, log)).exitCode
      }
      // Staged files never change under a running server: `up` on a running stack leaves them for the next restart.
      const running = action === 'up' && (await node.projectContainers()).some(c => c.project === `chr-${stack.slug}` && c.state === 'running')
      if (!running) return startWithStaged(stack, log, runUp, { restartRun: action === 'redeploy' ? runId : undefined })
      if (await hasStaged(stack)) log('staged files wait for the next restart\n')
      return runUp(await renderSecretFiles(stack))
    }
    for (const args of steps) {
      log(`$ docker compose ${args.join(' ')}\n`)
      const r = await node.compose(project, args, log)
      if (r.exitCode !== 0) return r.exitCode
    }
    if (action === 'down') await node.secrets.clear(stack.slug)
    return 0
  }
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
