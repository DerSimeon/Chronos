const PUBLIC = new Set(['/login', '/recover'])

export default defineNuxtRouteMiddleware((to) => {
  // A server error (e.g. a failed /auth/discord callback) renders the app at the failing URL: show the error,
  // don't turn it into a sign-in redirect that hides what went wrong.
  if (useError().value) return
  const { loggedIn, user } = useUserSession()
  if (!loggedIn.value && !PUBLIC.has(to.path) && !to.path.startsWith('/invite/')) return navigateTo({ path: '/login', query: to.fullPath === '/' ? {} : { next: to.fullPath } })
  if (loggedIn.value && to.path === '/login') return navigateTo(safeNext(to.query.next))
  // First sign-in: pick a display name and language before anything else.
  if (loggedIn.value && !user.value?.locale && to.path !== '/welcome') return navigateTo({ path: '/welcome', query: to.fullPath === '/' ? {} : { next: to.fullPath } })
})
