import * as z from 'zod'

const body = z.object({ code: z.string().min(20).max(200) })

/** Redeems a one-time code from `bun run recover <username>`. Works whatever CHRONOS_AUTH_METHODS says. */
export default defineEventHandler(async (event) => {
  await assertLoginAllowed(event)
  const { code } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  const rc = await db.recoveryCode.findUnique({ where: { hash: hashToken(code) }, include: { user: { include: { roleRef: true } } } })

  // Single use: only the request that flips usedAt from null wins.
  const claimed = rc && rc.expiresAt > new Date()
    ? await db.recoveryCode.updateMany({ where: { id: rc.id, usedAt: null }, data: { usedAt: new Date() } })
    : { count: 0 }

  if (!rc || claimed.count !== 1 || rc.user.disabledAt) {
    await loginFailed(event)
    await audit(event, { action: 'auth.recover', result: 'denied', actor: { type: 'anonymous', name: rc?.user.username } })
    throw createError({ statusCode: 401, statusMessage: 'Recovery code is invalid, expired or already used', data: { code: 'invalid_recovery_code' } })
  }
  await startSession(event, rc.user, 'recovery')
  return { ok: true }
})
