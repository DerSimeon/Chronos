import * as z from 'zod'

const body = z.object({
  username: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/, 'Letters, digits, . _ - only'),
  password: z.string().min(8).max(256),
  role: z.enum(ROLES)
})

export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const { username, password, role } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  if (await db.user.findUnique({ where: { username } })) {
    throw createError({ statusCode: 409, statusMessage: 'Username taken', data: { code: 'conflict' } })
  }
  const user = await db.user.create({ data: { username, role, passwordHash: await hashPassword(password) }, select: userSelect })
  await audit(event, { action: 'user.create', resourceType: 'user', resourceId: user.id, detail: { username, role } })
  setResponseStatus(event, 201)
  return user
})
