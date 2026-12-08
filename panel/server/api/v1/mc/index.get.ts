/** Last Velocity report (proxy count, backends, players) with `stale` past 30 s; null before the first. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'mc:read')
  return mcView()
})
