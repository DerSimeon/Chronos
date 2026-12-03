import * as z from 'zod'

const body = z.object({
  username: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/, 'Letters, digits, . _ - only'),
  password: z.string().min(8).max(256).optional(),
  discordId: discordIdSchema.optional(),
  role: z.enum(ROLES)
}).refine(b => b.password || b.discordId, 'Give a password, a Discord ID, or both')

export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const { username, password, discordId, role } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  if (await db.user.findUnique({ where: { username } })) {
    throw createError({ statusCode: 409, statusMessage: 'Username taken', data: { code: 'conflict' } })
  }
  if (discordId && await db.userIdentity.findUnique({ where: { provider_subject: { provider: 'discord', subject: discordId } } })) {
    throw createError({ statusCode: 409, statusMessage: 'That Discord account is linked to another user', data: { code: 'conflict' } })
  }
  // One statement: user and identity are created together or not at all.
  const user = await db.user.create({
    data: {
      username,
      role,
      passwordHash: password ? await hashPassword(password) : null,
      identities: discordId ? { create: { provider: 'discord', subject: discordId } } : undefined
    },
    include: userInclude
  })
  await audit(event, { action: 'user.create', resourceType: 'user', resourceId: user.id, detail: { username, role, discordId } })
  setResponseStatus(event, 201)
  return toUserDto(user)
})
