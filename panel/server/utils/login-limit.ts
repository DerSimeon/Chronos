import type { H3Event } from 'h3'

/**
 * Failed logins per key (IP, username): after `max` failures in `windowMs`, further attempts are
 * refused without checking. ponytail: in-memory, per process; fine for one panel process.
 */
export function createLoginLimiter(max = 10, windowMs = 10 * 60_000, now = () => Date.now()) {
  const fails = new Map<string, number[]>()
  const recent = (key: string) => {
    const r = (fails.get(key) ?? []).filter(t => now() - t < windowMs)
    if (r.length) fails.set(key, r)
    else fails.delete(key)
    return r
  }
  return {
    blocked: (key: string) => recent(key).length >= max,
    fail(key: string) {
      fails.set(key, [...recent(key), now()])
    },
    reset(key: string) {
      fails.delete(key)
    },
    /** Seconds until the oldest failure in the window expires (for Retry-After). */
    retryAfter: (key: string) => Math.max(1, Math.ceil(((recent(key)[0] ?? now()) + windowMs - now()) / 1000))
  }
}

/** The caller's IP. X-Forwarded-For counts only with CHRONOS_TRUST_PROXY=true (panel behind a reverse proxy). */
export function clientIp(event: H3Event) {
  return getRequestIP(event, { xForwardedFor: process.env.CHRONOS_TRUST_PROXY === 'true' }) ?? 'unknown'
}

// Web logins: per IP, and per username so rotating IPs can't hammer one account.
const byIp = createLoginLimiter(20)
const byUser = createLoginLimiter(10)

/** Throws 429 when this IP or username has failed too often. Call before checking credentials. */
export async function assertLoginAllowed(event: H3Event, username?: string) {
  const ip = `ip:${clientIp(event)}`
  const user = username ? `user:${username.toLowerCase()}` : null
  const hit = byIp.blocked(ip) ? byIp.retryAfter(ip) : user && byUser.blocked(user) ? byUser.retryAfter(user) : null
  if (hit === null) return
  await audit(event, { action: 'auth.login', result: 'denied', actor: { type: 'anonymous', name: username }, detail: { reason: 'rate_limited' } })
  setResponseHeader(event, 'retry-after', hit)
  throw createError({ statusCode: 429, statusMessage: 'Too many failed attempts, try again later', data: { code: 'rate_limited', retryAfter: hit } })
}

export function loginFailed(event: H3Event, username?: string) {
  byIp.fail(`ip:${clientIp(event)}`)
  if (username) byUser.fail(`user:${username.toLowerCase()}`)
}
export function loginSucceeded(username: string) {
  byUser.reset(`user:${username.toLowerCase()}`)
}
