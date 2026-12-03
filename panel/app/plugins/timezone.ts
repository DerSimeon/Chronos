/**
 * Times render in the browser's timezone, on the server too: the browser stores it in a cookie and SSR
 * formats with it, so server and client HTML match (the container runs in UTC). Only the very first
 * visit, before the cookie exists, renders server times in UTC.
 */
export default defineNuxtPlugin(() => {
  const cookie = useCookie<string | null>('chronos_tz', { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })
  if (import.meta.client) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (cookie.value !== tz) cookie.value = tz
  }
  let tz = cookie.value ?? undefined
  try {
    if (tz) new Intl.DateTimeFormat('en', { timeZone: tz })
  } catch {
    tz = undefined // forged or unknown zone: fall back to the runtime's
  }
  return { provide: { displayTz: tz } }
})
