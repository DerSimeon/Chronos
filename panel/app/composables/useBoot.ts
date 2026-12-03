/**
 * The boot screen: shown on the first load of a browser session and right after sign-in.
 * `chronos_boot` is a session cookie, so the server already knows whether to render it (no flash on
 * reloads). startSession() clears the cookie, so redirect logins (Discord, recovery) get it too.
 */
export function useBoot() {
  const seen = useCookie<string | null>('chronos_boot', { sameSite: 'lax' })
  const { loggedIn } = useUserSession()
  // Signed out (login page) there is nothing to check yet; it plays after sign-in instead.
  const active = useState('boot-active', () => !seen.value && loggedIn.value)
  return {
    active,
    /** Play it now (password login is a client navigation, no page load). */
    play: () => (active.value = true),
    done() {
      seen.value = '1'
      active.value = false
    }
  }
}
