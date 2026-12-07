export const DEPLOY_STEPS: Record<string, string[][]> = {
  up: [['up', '--detach', '--remove-orphans']],
  down: [['down', '--remove-orphans']],
  pull: [['pull']],
  redeploy: [['pull'], ['up', '--detach', '--remove-orphans', '--force-recreate']]
}

type DeployStack = Parameters<typeof composeProject>[0] & Parameters<typeof assertBudget>[0] & Parameters<typeof renderSecretFiles>[0] & Parameters<typeof stackOverride>[0]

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
    if (cfg.ok) await node.ensureBindDirs(stack.slug, bindSources(cfg.config))
    // external in the override: compose refuses to start if one was removed outside the panel
    for (const n of stack.networks) await node.networks.ensure(dockerNetwork(n))
    // Secret env reaches compose only as child env (the override names the vars without values).
    Object.assign(project.vars, await renderSecretFiles(stack))
  }
  return async (log) => {
    for (const args of steps) {
      log(`$ docker compose ${args.join(' ')}\n`)
      const r = await node.compose(project, args, log)
      if (r.exitCode !== 0) return r.exitCode
    }
    if (action === 'down') await node.secrets.clear(stack.slug)
    return 0
  }
}
