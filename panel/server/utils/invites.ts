import { randomBytes } from 'node:crypto'

export const INVITE_PREFIX = 'inv_'

/** Link token for a new invite: only the hash is stored, the URL is shown once. */
export function newInviteToken() {
  const token = INVITE_PREFIX + randomBytes(32).toString('base64url')
  return { token, hash: hashToken(token) }
}

export function inviteUrl(token: string) {
  return `${(process.env.CHRONOS_PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '')}/invite/${token}`
}

/** The open invite for a link token, or null (unknown, used, expired). */
export async function findOpenInvite(token: string) {
  if (!token.startsWith(INVITE_PREFIX) || token.length > 100) return null
  const inv = await usePrisma().invite.findUnique({ where: { hash: hashToken(token) } })
  return inv && !inv.usedAt && inv.expiresAt > new Date() ? inv : null
}

const invalid = () => createError({ statusCode: 410, statusMessage: 'This invite link is invalid, expired or already used', data: { code: 'invalid_invite' } })

/**
 * Creates the user an invite describes. Single use: claiming (usedAt null -> now) and creating the user are one
 * transaction, so a taken username leaves the invite open, and two parallel accepts can't both win.
 */
export async function redeemInvite(token: string, user: { username: string, passwordHash?: string, discord?: { subject: string, displayName: string } }) {
  const inv = await findOpenInvite(token)
  if (!inv) throw invalid()
  return usePrisma().$transaction(async (tx) => {
    const claimed = await tx.invite.updateMany({ where: { id: inv.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } })
    if (claimed.count !== 1) throw invalid()
    if (await tx.user.findUnique({ where: { username: user.username } })) {
      throw createError({ statusCode: 409, statusMessage: 'Username taken', data: { code: 'conflict' } })
    }
    const created = await tx.user.create({
      data: {
        username: user.username,
        role: inv.role,
        resourceIds: inv.resourceIds,
        passwordHash: user.passwordHash ?? null,
        identities: user.discord ? { create: { provider: 'discord', subject: user.discord.subject, displayName: user.discord.displayName, lastLoginAt: new Date() } } : undefined
      },
      include: { roleRef: true }
    })
    await tx.invite.update({ where: { id: inv.id }, data: { usedById: created.id } })
    return { user: created, invite: inv }
  })
}

/** A free username from a Discord name: allowed characters only, numbered if taken. */
export async function freeUsername(base: string) {
  const clean = base.replace(/[^\w.-]/g, '').slice(0, 56) || 'user'
  const db = usePrisma()
  for (let i = 0; i < 50; i++) {
    const name = i ? `${clean}${i + 1}` : clean
    if (!await db.user.findUnique({ where: { username: name } })) return name
  }
  return `${clean}-${randomBytes(3).toString('hex')}`
}
