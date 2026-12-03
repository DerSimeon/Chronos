import type { H3Event } from 'h3'

/** Starts a browser session for `user` and writes the login audit event. */
export async function startSession(event: H3Event, user: { id: string, username: string, role: Role }, method: string) {
  await setUserSession(event, { user: { id: user.id, username: user.username, role: user.role } })
  await audit(event, { action: 'auth.login', actor: { type: 'user', id: user.id, name: user.username }, detail: { method } })
}
