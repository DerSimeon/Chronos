/** Run now: 202 with the JobRun, 409 if the stack is busy. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'schedule:run')
  const s = await loadSchedule(event, stack.id)
  const p = await requirePrincipal(event)
  const job = await fireSchedule(s.id, 'manual', { type: p.type, id: p.id, name: p.name })
  await audit(event, { action: 'schedule.run', resourceType: 'stack', resourceId: stack.id, detail: { scheduleId: s.id, runId: job?.id } })
  setResponseStatus(event, 202)
  return job
})
