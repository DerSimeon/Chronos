import * as z from 'zod'

const body = z.object({ current: z.string().max(256).optional(), password: z.string().min(8).max(256) })

export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const { current, password } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  const u = await db.user.findUniqueOrThrow({ where: { id: p.id } })
  // Users without a password (Discord-only, recovery) may set one without proving the old one.
  if (u.passwordHash && !(current && await verifyPassword(u.passwordHash, current))) {
    await audit(event, { action: 'account.password', result: 'denied' })
    throw createError({ statusCode: 403, statusMessage: 'Current password is wrong', data: { code: 'invalid_credentials' } })
  }
  await db.user.update({ where: { id: p.id }, data: { passwordHash: await hashPassword(password) } })
  await audit(event, { action: 'account.password', resourceType: 'user', resourceId: p.id })
  return { ok: true }
})
