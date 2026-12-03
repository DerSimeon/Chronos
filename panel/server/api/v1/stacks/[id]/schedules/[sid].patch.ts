export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'schedule:write')
  const current = await loadSchedule(event, stack.id)
  const patch = await readBody(event)
  // Validate the merged result so cron/tz/command rules see the whole schedule.
  const r = scheduleBody.safeParse({ ...current, ...(typeof patch === 'object' && patch ? patch : {}) })
  if (!r.success) throw createError({ statusCode: 400, statusMessage: r.error.issues[0]?.message ?? 'Invalid schedule', data: { code: 'invalid', issues: r.error.issues } })
  await requireScope(event, ACTION_SCOPE[r.data.action], stack.id)
  await usePrisma().schedule.update({ where: { id: current.id }, data: r.data })
  await syncSchedule(current.id)
  await audit(event, { action: 'schedule.update', resourceType: 'stack', resourceId: stack.id, detail: { scheduleId: current.id, ...r.data } })
  return usePrisma().schedule.findUniqueOrThrow({ where: { id: current.id } })
})
