import * as z from 'zod'

const body = z.object({
  displayName: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u, 'No control characters'),
  locale: z.enum(LOCALES)
})

/** Own display name and UI language. Also the first-sign-in step (locale null until saved). */
export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const input = await readValidatedBody(event, body.parse)
  const u = await usePrisma().user.update({ where: { id: p.id }, data: input, include: { roleRef: true } })
  await writeSession(event, u)
  await audit(event, { action: 'account.profile', resourceType: 'user', resourceId: u.id, detail: input })
  return sessionUser(u)
})
