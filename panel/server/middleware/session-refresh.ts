/**
 * Page requests: resolve the principal before the app renders, so a changed role (or an old session without
 * scopes) is rewritten into the cookie this response sends and the page renders with it. API calls refresh it
 * themselves; assets don't need it.
 */
export default defineEventHandler(async (event) => {
  const path = event.path
  if (event.method !== 'GET' || path.startsWith('/api/') || path.startsWith('/_') || path.startsWith('/auth/')) return
  if (!getCookie(event, useRuntimeConfig(event).session.name)) return
  await getPrincipal(event)
})
