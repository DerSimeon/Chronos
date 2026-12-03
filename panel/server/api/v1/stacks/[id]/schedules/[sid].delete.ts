export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'schedule:write')
  const s = await loadSchedule(event, stack.id)
  await usePrisma().schedule.delete({ where: { id: s.id } })
  await syncSchedule(s.id)
  await audit(event, { action: 'schedule.delete', resourceType: 'stack', resourceId: stack.id, detail: { scheduleId: s.id, name: s.name } })
  setResponseStatus(event, 204)
})
