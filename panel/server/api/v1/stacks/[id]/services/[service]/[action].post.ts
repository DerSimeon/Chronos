const ACTIONS = new Set(['start', 'stop', 'restart', 'kill'])

/**
 * Power actions for one service. Synchronous: returns when compose returns. Except a restart of the primary service
 * with restart backups on: 202 with the JobRun (`ok: true` plus its fields), since the backup can outlast a request.
 */
export default defineEventHandler(async (event) => {
  const action = getRouterParam(event, 'action')!
  if (!ACTIONS.has(action)) throw createError({ statusCode: 404, statusMessage: `Unknown action ${action}`, data: { code: 'not_found' } })
  const stack = await loadStack(event, 'server:power')
  const service = getServiceParam(event)
  const node = useNode(stack.nodeId)
  let r: { exitCode: number, output: string }
  // `start` on a running server with staged files stops it to apply them: a restart too.
  if (service === stack.primaryService && policyOf(stack).restart && (action === 'restart'
    || (action === 'start' && await hasStaged(stack) && (await node.projectContainers()).some(c => c.project === `chr-${stack.slug}` && c.state === 'running')))) {
    await assertStartable(stack) // refusals (conflicts, links) still answer this request
    const job = await startJob(event, stack.id, 'restart', (log, runId) => startWithStaged(stack, log, async (_vars, stopped) =>
      (await node.compose(composeProject(stack), stopped ? ['start'] : ['restart', service], log)).exitCode, { restartRun: runId }))
    await audit(event, { action: `service.${action}`, resourceType: 'stack', resourceId: stack.id, detail: { service, runId: job.id } })
    setResponseStatus(event, 202)
    return { ok: true, ...job }
  }
  if ((action === 'start' || action === 'restart') && service === stack.primaryService && await hasStaged(stack)) {
    // Staged files: stop the whole stack, apply, start it again; under the job lock so no backup runs meanwhile.
    let output = ''
    const log = (s: string) => {
      output += s
    }
    try {
      r = { exitCode: await withStackLock(stack.id, () => startWithStaged(stack, log, async (_vars, stopped) =>
        (await node.compose(composeProject(stack), stopped ? ['start'] : [action, service], log)).exitCode, { event })), output }
    } catch (e) {
      if (e && typeof e === 'object' && 'statusCode' in e) throw e // 409 staged_conflict / staged_exposed / bind_link / busy
      // The apply failed with the stack stopped: say so and which files went through (output).
      await audit(event, { action: `service.${action}`, result: 'error', resourceType: 'stack', resourceId: stack.id, detail: { service, staged: 'apply_failed' } })
      throw createError({ statusCode: 502, statusMessage: 'Applying staged files failed', data: { code: 'staged_apply_failed', output } })
    }
  } else {
    if (action === 'start' || action === 'restart') {
      // Not while a job (or a staged apply) holds the stack: a sidecar started mid-apply would see half-moved files.
      if (isBusy(stack.id)) throw createError({ statusCode: 409, statusMessage: 'Another operation is running for this stack', data: { code: 'busy' } })
      await prepareBinds(stack)
      await renderSecretFiles(stack)
    }
    r = await node.compose(composeProject(stack), [action, service])
  }
  await audit(event, {
    action: `service.${action}`, result: r.exitCode === 0 ? 'ok' : 'error', resourceType: 'stack', resourceId: stack.id,
    detail: { service, exitCode: r.exitCode }
  })
  if (r.exitCode !== 0) throw createError({ statusCode: 502, statusMessage: `docker compose ${action} failed`, data: { code: 'compose_failed', output: r.output } })
  return { ok: true, output: r.output }
})
