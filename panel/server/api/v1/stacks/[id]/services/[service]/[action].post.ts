const ACTIONS = new Set(['start', 'stop', 'restart', 'kill'])

/** Power actions for one service. Synchronous: returns when compose returns. */
export default defineEventHandler(async (event) => {
  const action = getRouterParam(event, 'action')!
  if (!ACTIONS.has(action)) throw createError({ statusCode: 404, statusMessage: `Unknown action ${action}`, data: { code: 'not_found' } })
  const stack = await loadStack(event, 'server:power')
  const service = getServiceParam(event)
  if (action === 'start' || action === 'restart') await renderSecretFiles(stack)
  const r = await useNode(stack.nodeId).compose(composeProject(stack), [action, service])
  await audit(event, {
    action: `service.${action}`, result: r.exitCode === 0 ? 'ok' : 'error', resourceType: 'stack', resourceId: stack.id,
    detail: { service, exitCode: r.exitCode }
  })
  if (r.exitCode !== 0) throw createError({ statusCode: 502, statusMessage: `docker compose ${action} failed`, data: { code: 'compose_failed', output: r.output } })
  return { ok: true, output: r.output }
})
