/** up | down | pull | redeploy. Returns 202 with the JobRun; poll GET /api/v1/runs/:id. */
export default defineEventHandler(async (event) => {
  const action = getRouterParam(event, 'action')!
  if (!DEPLOY_STEPS[action]) throw createError({ statusCode: 404, statusMessage: `Unknown action ${action}`, data: { code: 'not_found' } })
  const stack = await loadStack(event, 'stack:deploy')
  const job = await startJob(event, stack.id, action, await deployWork(stack, action))
  await audit(event, { action: `stack.${action}`, resourceType: 'stack', resourceId: stack.id, detail: { runId: job.id } })
  setResponseStatus(event, 202)
  return job
})
