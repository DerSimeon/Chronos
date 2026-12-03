const ACTIONS: Record<string, string[][]> = {
  up: [['up', '--detach', '--remove-orphans']],
  down: [['down', '--remove-orphans']],
  pull: [['pull']],
  redeploy: [['pull'], ['up', '--detach', '--remove-orphans', '--force-recreate']]
}

/** up | down | pull | redeploy. Returns 202 with the JobRun; poll GET /api/v1/runs/:id. */
export default defineEventHandler(async (event) => {
  const action = getRouterParam(event, 'action')!
  const steps = ACTIONS[action]
  if (!steps) throw createError({ statusCode: 404, statusMessage: `Unknown action ${action}`, data: { code: 'not_found' } })
  const stack = await loadStack(event, 'stack:deploy')
  const project = composeProject(stack)
  const node = useNode(stack.nodeId)

  // The file on disk could be stale or missing (e.g. restored DB); always deploy what the DB says.
  await node.writeCompose(stack.slug, stack.compose)
  if (action === 'up' || action === 'redeploy') {
    const cfg = await node.composeConfig(project, stack.compose)
    if (cfg.ok) await node.ensureBindDirs(stack.slug, bindSources(cfg.config))
  }
  const job = await startJob(event, stack.id, action, async (log) => {
    for (const args of steps) {
      log(`$ docker compose ${args.join(' ')}\n`)
      const r = await node.compose(project, args, log)
      if (r.exitCode !== 0) return r.exitCode
    }
    return 0
  })
  await audit(event, { action: `stack.${action}`, resourceType: 'stack', resourceId: stack.id, detail: { runId: job.id } })
  setResponseStatus(event, 202)
  return job
})
