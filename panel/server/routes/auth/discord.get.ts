/**
 * Discord OAuth. Two modes, decided by whether a session already exists:
 * - logged in: link the Discord account to the current user (from /account)
 * - logged out: log in as the user this Discord account is linked to; unknown accounts are rejected (no sign-up)
 */
import type { H3Event } from 'h3'

const handler = defineOAuthDiscordEventHandler({
  config: { scope: ['identify'] },
  async onSuccess(e, { user: d }: { user: { id: string, username: string, global_name?: string | null } }) {
    // nuxt-auth-utils types this as nuxt/server's RequestEvent; at runtime it is the h3 event our utils take.
    const event = e as unknown as H3Event
    const db = usePrisma()
    const displayName = d.global_name || d.username
    const identity = await db.userIdentity.findUnique({
      where: { provider_subject: { provider: 'discord', subject: d.id } },
      include: { user: true }
    })
    const current = await getPrincipal(event)

    if (current?.type === 'user') {
      if (identity && identity.userId !== current.id) {
        await audit(event, { action: 'auth.discord.link', result: 'denied', detail: { discordId: d.id, reason: 'linked_to_other_user' } })
        return sendRedirect(event, '/account?error=discord_taken')
      }
      if (!identity) {
        await db.userIdentity.upsert({
          where: { userId_provider: { userId: current.id, provider: 'discord' } },
          create: { userId: current.id, provider: 'discord', subject: d.id, displayName },
          update: { subject: d.id, displayName }
        })
        await audit(event, { action: 'auth.discord.link', resourceType: 'user', resourceId: current.id, detail: { discordId: d.id, displayName } })
      }
      return sendRedirect(event, '/account?linked=discord')
    }

    if (!identity || identity.user.disabledAt) {
      await audit(event, { action: 'auth.login', result: 'denied', actor: { type: 'anonymous', name: `discord:${displayName}` }, detail: { method: 'discord', discordId: d.id, reason: identity ? 'disabled' : 'not_linked' } })
      return sendRedirect(event, '/login?error=discord_not_linked')
    }
    await db.userIdentity.update({ where: { id: identity.id }, data: { displayName, lastLoginAt: new Date() } })
    await startSession(event, identity.user, 'discord')
    return sendRedirect(event, '/')
  },
  async onError(e, error) {
    const event = e as unknown as H3Event
    await audit(event, { action: 'auth.login', result: 'error', actor: { type: 'anonymous' }, detail: { method: 'discord', error: error.message } })
    return sendRedirect(event, '/login?error=discord_failed')
  }
})

export default defineEventHandler((event) => {
  if (!authMethods().discord) throw createError({ statusCode: 404, statusMessage: 'Discord login is disabled', data: { code: 'method_disabled' } })
  return handler(event as unknown as Parameters<typeof handler>[0])
})
