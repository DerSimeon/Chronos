export interface AuthMethods {
  password: boolean
  discord: boolean
}

let cached: AuthMethods | undefined

/**
 * Enabled login methods from CHRONOS_AUTH_METHODS ("password", "discord" or "password,discord"; default "password").
 * Recovery codes (`bun run recover`) work regardless.
 */
export function authMethods(): AuthMethods {
  if (cached) return cached
  const raw = (process.env.CHRONOS_AUTH_METHODS || 'password').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  const unknown = raw.filter(m => m !== 'password' && m !== 'discord')
  if (unknown.length) throw new Error(`[chronos] Unknown CHRONOS_AUTH_METHODS: ${unknown.join(', ')}`)
  const methods = { password: raw.includes('password'), discord: raw.includes('discord') }
  if (!methods.password && !methods.discord) throw new Error('[chronos] CHRONOS_AUTH_METHODS enables no login method')
  if (methods.discord && !(process.env.NUXT_OAUTH_DISCORD_CLIENT_ID && process.env.NUXT_OAUTH_DISCORD_CLIENT_SECRET)) {
    throw new Error('[chronos] Discord login needs NUXT_OAUTH_DISCORD_CLIENT_ID and NUXT_OAUTH_DISCORD_CLIENT_SECRET')
  }
  cached = methods
  return methods
}

/** Can this user still log in with the enabled methods (ignoring recovery)? */
export function hasUsableLogin(user: { passwordHash: string | null }, providers: string[]) {
  const m = authMethods()
  return (m.password && !!user.passwordHash) || (m.discord && providers.includes('discord'))
}
