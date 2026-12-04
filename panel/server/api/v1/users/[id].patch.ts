import * as z from 'zod'

const body = z.object({
  role: roleNameSchema.optional(),
  /** Stacks the user may see; [] = all. */
  resourceIds: resourceIdsSchema.optional(),
  password: z.string().min(8).max(256).optional(),
  disabled: z.boolean().optional(),
  /** null unlinks */
  discordId: discordIdSchema.nullable().optional()
})

export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:users')
  const id = getRouterParam(event, 'id')!
  const input = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  const user = await db.user.findUnique({ where: { id } })
  if (!user) throw createError({ statusCode: 404, statusMessage: 'User not found', data: { code: 'not_found' } })

  // Only within the editor's own rights: the user as they are, and the new role and stack access.
  await assertCanManageUser(event, p, user)
  if (input.role) await assertCanGrant(event, p, roleScopes(await findRole(input.role)))
  if (input.resourceIds) await assertCanGrantStacks(event, p, input.resourceIds)

  const losesAdmin = user.role === 'admin' && ((input.role && input.role !== 'admin') || input.disabled)
  if (losesAdmin) await assertNotLastAdmin(id)

  await db.user.update({
    where: { id },
    data: {
      role: input.role,
      resourceIds: input.resourceIds,
      disabledAt: input.disabled === undefined ? undefined : input.disabled ? new Date() : null,
      passwordHash: input.password ? await hashPassword(input.password) : undefined
    }
  })
  if (input.discordId !== undefined) await setDiscordIdentity(id, input.discordId)

  await audit(event, {
    action: 'user.update', resourceType: 'user', resourceId: id,
    detail: { role: input.role, resourceIds: input.resourceIds, disabled: input.disabled, passwordChanged: !!input.password, discordId: input.discordId }
  })
  return toUserDto(await db.user.findUniqueOrThrow({ where: { id }, include: userInclude }))
})
