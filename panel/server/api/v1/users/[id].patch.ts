import * as z from 'zod'

const body = z.object({
  role: z.enum(ROLES).optional(),
  password: z.string().min(8).max(256).optional(),
  disabled: z.boolean().optional(),
  /** null unlinks */
  discordId: discordIdSchema.nullable().optional()
})

export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const id = getRouterParam(event, 'id')!
  const input = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  const user = await db.user.findUnique({ where: { id } })
  if (!user) throw createError({ statusCode: 404, statusMessage: 'User not found', data: { code: 'not_found' } })

  const losesAdmin = user.role === 'admin' && ((input.role && input.role !== 'admin') || input.disabled)
  if (losesAdmin) await assertNotLastAdmin(id)

  await db.user.update({
    where: { id },
    data: {
      role: input.role,
      disabledAt: input.disabled === undefined ? undefined : input.disabled ? new Date() : null,
      passwordHash: input.password ? await hashPassword(input.password) : undefined
    }
  })
  if (input.discordId !== undefined) await setDiscordIdentity(id, input.discordId)

  await audit(event, {
    action: 'user.update', resourceType: 'user', resourceId: id,
    detail: { role: input.role, disabled: input.disabled, passwordChanged: !!input.password, discordId: input.discordId }
  })
  return toUserDto(await db.user.findUniqueOrThrow({ where: { id }, include: userInclude }))
})
