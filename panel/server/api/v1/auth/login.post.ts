import * as z from 'zod'

const body = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256) })

// Compared against when the user has no password, so timing does not reveal valid usernames.
let dummyHash: Promise<string> | undefined

export default defineEventHandler(async (event) => {
  if (!authMethods().password) {
    throw createError({ statusCode: 403, statusMessage: 'Password login is disabled', data: { code: 'method_disabled' } })
  }
  const { username, password } = await readValidatedBody(event, body.parse)
  await assertLoginAllowed(event, username)
  const user = await usePrisma().user.findUnique({ where: { username }, include: { roleRef: true } })

  dummyHash ??= hashPassword('dummy-password-for-timing')
  const ok = await verifyPassword(user?.passwordHash ?? await dummyHash, password)

  if (!user || !user.passwordHash || !ok || user.disabledAt) {
    await loginFailed(event, username)
    await audit(event, { action: 'auth.login', result: 'denied', actor: { type: 'anonymous', name: username }, detail: { method: 'password' } })
    throw createError({ statusCode: 401, statusMessage: 'Invalid username or password', data: { code: 'invalid_credentials' } })
  }

  await loginSucceeded(username)
  await startSession(event, user, 'password')
  return { ok: true }
})
