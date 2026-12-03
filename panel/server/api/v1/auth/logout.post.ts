export default defineEventHandler(async (event) => {
  const p = await getPrincipal(event)
  await clearUserSession(event)
  if (p) await audit(event, { action: 'auth.logout' })
  return { ok: true }
})
