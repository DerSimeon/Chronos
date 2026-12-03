import type { H3Event } from 'h3'

export const LOCALES = ['en', 'de'] as const
export type Locale = typeof LOCALES[number]

interface SessionUserRow { id: string, username: string, role: Role, displayName: string | null, locale: string | null }

/** What the browser session carries about the user (the UI reads it without a request). */
export function sessionUser(u: SessionUserRow) {
  const locale = (LOCALES as readonly string[]).includes(u.locale ?? '') ? u.locale as Locale : null
  return { id: u.id, username: u.username, role: u.role, displayName: u.displayName, locale }
}

/** Starts a browser session for `user` and writes the login audit event. */
export async function startSession(event: H3Event, user: SessionUserRow, method: string) {
  await setUserSession(event, { user: sessionUser(user) })
  // Replays the boot screen (app/composables/useBoot.ts) on the first page after any sign-in.
  deleteCookie(event, 'chronos_boot')
  await audit(event, { action: 'auth.login', actor: { type: 'user', id: user.id, name: user.username }, detail: { method } })
}
