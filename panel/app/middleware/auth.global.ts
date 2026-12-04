const PUBLIC = new Set(['/login', '/recover'])

export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn, user } = useUserSession()
  if (!loggedIn.value && !PUBLIC.has(to.path) && !to.path.startsWith('/invite/')) return navigateTo('/login')
  if (loggedIn.value && to.path === '/login') return navigateTo('/')
  // First sign-in: pick a display name and language before anything else.
  if (loggedIn.value && !user.value?.locale && to.path !== '/welcome') return navigateTo('/welcome')
})
