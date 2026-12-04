/** Kills every service of the stack (SIGKILL, containers stay). Synchronous like the per-service actions. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:power')
  const r = await useNode(stack.nodeId).compose(composeProject(stack), ['kill'])
  await audit(event, {
    action: 'stack.kill', result: r.exitCode === 0 ? 'ok' : 'error', resourceType: 'stack', resourceId: stack.id,
    detail: { exitCode: r.exitCode }
  })
  if (r.exitCode !== 0) throw createError({ statusCode: 502, statusMessage: 'docker compose kill failed', data: { code: 'compose_failed', output: r.output } })
  return { ok: true, output: r.output }
})
