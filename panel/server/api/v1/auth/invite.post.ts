import * as z from 'zod'

const body = z.object({
  token: z.string().min(10).max(100),
  username: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/, 'Letters, digits, . _ - only'),
  password: z.string().min(8).max(256)
})

/** Public: accepts an invite with a username and password, then signs the new user in. Password login only. */
export default defineEventHandler(async (event) => {
  if (!authMethods().password) {
    throw createError({ statusCode: 403, statusMessage: 'Password login is disabled', data: { code: 'method_disabled' } })
  }
  await assertLoginAllowed(event)
  const input = await readValidatedBody(event, body.parse)
  if (!await findOpenInvite(input.token)) await loginFailed(event) // guessing links counts like a wrong password
  const { user, invite } = await redeemInvite(input.token, { username: input.username, passwordHash: await hashPassword(input.password) })
  await audit(event, {
    action: 'invite.accept', actor: { type: 'user', id: user.id, name: user.username }, resourceType: 'invite', resourceId: invite.id,
    detail: { username: user.username, role: user.role, method: 'password' }
  })
  await startSession(event, user, 'invite')
  return { ok: true }
})
