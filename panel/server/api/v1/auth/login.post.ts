import * as z from 'zod'

const body = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256) })

// Compared against when the user does not exist, so timing does not reveal valid usernames.
let dummyHash: Promise<string> | undefined

export default defineEventHandler(async (event) => {
  const { username, password } = await readValidatedBody(event, body.parse)
  const user = await usePrisma().user.findUnique({ where: { username } })

  dummyHash ??= hashPassword('dummy-password-for-timing')
  const ok = await verifyPassword(user?.passwordHash ?? await dummyHash, password)

  if (!user || !ok || user.disabledAt) {
    await audit(event, { action: 'auth.login', result: 'denied', actor: { type: 'anonymous', name: username } })
    throw createError({ statusCode: 401, statusMessage: 'Invalid username or password', data: { code: 'invalid_credentials' } })
  }

  await setUserSession(event, { user: { id: user.id, username: user.username, role: user.role } })
  await audit(event, { action: 'auth.login', actor: { type: 'user', id: user.id, name: user.username } })
  return { ok: true }
})
