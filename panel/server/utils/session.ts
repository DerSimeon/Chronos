import type { H3Event } from 'h3'

export const LOCALES = ['en', 'de'] as const
export type Locale = typeof LOCALES[number]

/** A user row with its role (`include: { roleRef: true }`). */
export interface SessionUserRow { id: string, username: string, role: string, displayName: string | null, locale: string | null, roleRef: { name: string, scopes: string[] } }

/** What the browser session carries about the user (the UI reads it without a request). */
export function sessionUser(u: SessionUserRow) {
  const locale = (LOCALES as readonly string[]).includes(u.locale ?? '') ? u.locale as Locale : null
  return { id: u.id, username: u.username, role: u.role, displayName: u.displayName, locale, scopes: roleScopes(u.roleRef) }
}

/**
 * Writes the session's user. Replaces instead of merging: setUserSession merges arrays (defu), so removed scopes
 * would stay in the cookie.
 */
export async function writeSession(event: H3Event, u: SessionUserRow) {
  await replaceUserSession(event, { user: sessionUser(u) })
}

/** Starts a browser session for `user` and writes the login audit event. */
export async function startSession(event: H3Event, user: SessionUserRow, method: string) {
  await writeSession(event, user)
  // Replays the boot screen (app/composables/useBoot.ts) on the first page after any sign-in.
  deleteCookie(event, 'chronos_boot')
  await audit(event, { action: 'auth.login', actor: { type: 'user', id: user.id, name: user.username }, detail: { method } })
}
