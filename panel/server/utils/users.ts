import * as z from 'zod'

export const userInclude = { identities: { select: { provider: true, subject: true, displayName: true } } } as const

/** API shape of a user: never includes the password hash. */
export function toUserDto(u: {
  id: string
  username: string
  role: Role
  disabledAt: Date | null
  createdAt: Date
  passwordHash: string | null
  identities: { provider: string, subject: string, displayName: string | null }[]
}) {
  const { passwordHash, ...rest } = u
  return { ...rest, hasPassword: !!passwordHash }
}

/** Discord user ids are numeric snowflakes. */
export const discordIdSchema = z.string().regex(/^\d{15,22}$/, 'Discord user ID (numeric)')

/** Keeps at least one enabled admin, so the panel can't lock itself out. */
export async function assertNotLastAdmin(userId: string) {
  const others = await usePrisma().user.count({ where: { role: 'admin', disabledAt: null, id: { not: userId } } })
  if (others === 0) throw createError({ statusCode: 409, statusMessage: 'Cannot remove the last admin', data: { code: 'last_admin' } })
}

/** Links (or with null unlinks) a Discord account for a user; 409 if it belongs to someone else. */
export async function setDiscordIdentity(userId: string, discordId: string | null) {
  const db = usePrisma()
  if (discordId === null) {
    await db.userIdentity.deleteMany({ where: { userId, provider: 'discord' } })
    return
  }
  const taken = await db.userIdentity.findUnique({ where: { provider_subject: { provider: 'discord', subject: discordId } } })
  if (taken && taken.userId !== userId) {
    throw createError({ statusCode: 409, statusMessage: 'That Discord account is linked to another user', data: { code: 'conflict' } })
  }
  await db.userIdentity.upsert({
    where: { userId_provider: { userId, provider: 'discord' } },
    create: { userId, provider: 'discord', subject: discordId },
    update: { subject: discordId }
  })
}
