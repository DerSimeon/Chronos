/**
 * Discord OAuth. Two modes, decided by whether a session already exists:
 * - logged in: link the Discord account to the current user (from /account)
 * - logged out: log in as the user this Discord account is linked to; unknown accounts are rejected, unless the
 *   flow started from an invite link (/auth/discord?invite=<token>): then the invite creates a user linked to it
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
      include: { user: { include: { roleRef: true } } }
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

    const inviteToken = getCookie(event, INVITE_COOKIE)
    if (inviteToken) deleteCookie(event, INVITE_COOKIE, { path: '/auth/discord' })
    if (!identity && inviteToken) {
      try {
        const { user, invite } = await redeemInvite(inviteToken, { username: await freeUsername(d.username), discord: { subject: d.id, displayName } })
        await audit(event, {
          action: 'invite.accept', actor: { type: 'user', id: user.id, name: user.username }, resourceType: 'invite', resourceId: invite.id,
          detail: { username: user.username, role: user.role, method: 'discord', discordId: d.id }
        })
        await startSession(event, user, 'invite')
        return sendRedirect(event, '/')
      } catch {
        await audit(event, { action: 'invite.accept', result: 'denied', actor: { type: 'anonymous', name: `discord:${displayName}` }, detail: { method: 'discord', discordId: d.id } })
        return sendRedirect(event, '/login?error=invite_invalid')
      }
    }

    if (!identity || identity.user.disabledAt) {
      await audit(event, { action: 'auth.login', result: 'denied', actor: { type: 'anonymous', name: `discord:${displayName}` }, detail: { method: 'discord', discordId: d.id, reason: identity ? 'disabled' : 'not_linked' } })
      return sendRedirect(event, '/login?error=discord_not_linked')
    }
    await db.userIdentity.update({ where: { id: identity.id }, data: { displayName, lastLoginAt: new Date() } })
    await startSession(event, identity.user, 'discord')
    const next = safeNext(getCookie(event, NEXT_COOKIE))
    deleteCookie(event, NEXT_COOKIE, { path: '/auth/discord' })
    return sendRedirect(event, next)
  },
  async onError(e, error) {
    const event = e as unknown as H3Event
    await audit(event, { action: 'auth.login', result: 'error', actor: { type: 'anonymous' }, detail: { method: 'discord', error: error.message } })
    return sendRedirect(event, '/login?error=discord_failed')
  }
})

const INVITE_COOKIE = 'chronos_invite'
const NEXT_COOKIE = 'chronos_next'

export default defineEventHandler(async (event) => {
  if (!authMethods().discord) throw createError({ statusCode: 404, statusMessage: 'Discord login is disabled', data: { code: 'method_disabled' } })
  // Start of an invite sign-up: keep the link token across the Discord round trip (10 minutes, this route only).
  const invite = getQuery(event).invite
  if (typeof invite === 'string' && invite.startsWith(INVITE_PREFIX) && invite.length <= 100) {
    // Signed in: the callback would link Discord to this account and leave the invite unused. Back to the invite page.
    if ((await getPrincipal(event))?.type === 'user') return sendRedirect(event, `/invite/${encodeURIComponent(invite)}`)
    setCookie(event, INVITE_COOKIE, invite, { httpOnly: true, sameSite: 'lax', secure: (process.env.CHRONOS_PUBLIC_URL ?? '').startsWith('https://'), path: '/auth/discord', maxAge: 600 })
  }
  // Sign-in from a page that needs it (e.g. an agent's /oauth/authorize): come back there afterwards.
  const next = safeNext(getQuery(event).next)
  if (next !== '/') setCookie(event, NEXT_COOKIE, next, { httpOnly: true, sameSite: 'lax', secure: (process.env.CHRONOS_PUBLIC_URL ?? '').startsWith('https://'), path: '/auth/discord', maxAge: 600 })
  try {
    return await handler(event as unknown as Parameters<typeof handler>[0])
  } catch (error) {
    // nuxt-auth-utils hands only 4xx answers to onError; Discord down (5xx) or unreachable is thrown past it.
    // Anything else (our own onSuccess) stays a real error.
    if ((error as Error).name !== 'FetchError') throw error
    await audit(event, { action: 'auth.login', result: 'error', actor: { type: 'anonymous' }, detail: { method: 'discord', error: (error as Error).message?.slice(0, 300) } })
    return sendRedirect(event, '/login?error=discord_unavailable')
  }
})
