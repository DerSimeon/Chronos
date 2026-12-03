import type { H3Event } from 'h3'

/** Where failures are counted. Postgres in the panel (survives restarts, shared by replicas); memory in tests. */
export interface FailureStore {
  /** Failure times (ms) for key after `from`, oldest first. */
  since: (key: string, from: number) => Promise<number[]>
  add: (key: string, at: number, windowMs: number) => Promise<void>
  clear: (key: string) => Promise<void>
}

const postgresStore: FailureStore = {
  since: async (key, from) => (await usePrisma().loginFailure.findMany({
    where: { key, at: { gt: new Date(from) } }, select: { at: true }, orderBy: { at: 'asc' }
  })).map(r => r.at.getTime()),
  async add(key, at, windowMs) {
    const db = usePrisma()
    await db.loginFailure.create({ data: { key, at: new Date(at) } })
    // Prune as we go: every limiter uses the same 10 min window, so older rows count for nobody.
    await db.loginFailure.deleteMany({ where: { at: { lt: new Date(at - windowMs) } } })
  },
  clear: async (key) => {
    await usePrisma().loginFailure.deleteMany({ where: { key } })
  }
}

export function memoryStore(): FailureStore {
  const m = new Map<string, number[]>()
  return {
    since: async (key, from) => (m.get(key) ?? []).filter(t => t > from),
    add: async (key, at) => {
      m.set(key, [...(m.get(key) ?? []), at])
    },
    clear: async (key) => {
      m.delete(key)
    }
  }
}

/**
 * Failed logins per key (IP, username): after `max` failures in `windowMs`, further attempts are
 * refused without checking.
 */
export function createLoginLimiter(max = 10, windowMs = 10 * 60_000, store = postgresStore, now = () => Date.now()) {
  const recent = (key: string) => store.since(key, now() - windowMs)
  return {
    blocked: async (key: string) => (await recent(key)).length >= max,
    fail: (key: string) => store.add(key, now(), windowMs),
    reset: (key: string) => store.clear(key),
    /** Seconds until the oldest failure in the window expires (for Retry-After). */
    retryAfter: async (key: string) => Math.max(1, Math.ceil((((await recent(key))[0] ?? now()) + windowMs - now()) / 1000))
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
  const hit = await byIp.blocked(ip) ? await byIp.retryAfter(ip) : user && await byUser.blocked(user) ? await byUser.retryAfter(user) : null
  if (hit === null) return
  await audit(event, { action: 'auth.login', result: 'denied', actor: { type: 'anonymous', name: username }, detail: { reason: 'rate_limited' } })
  setResponseHeader(event, 'retry-after', hit)
  throw createError({ statusCode: 429, statusMessage: 'Too many failed attempts, try again later', data: { code: 'rate_limited', retryAfter: hit } })
}

export async function loginFailed(event: H3Event, username?: string) {
  await byIp.fail(`ip:${clientIp(event)}`)
  if (username) await byUser.fail(`user:${username.toLowerCase()}`)
}
export async function loginSucceeded(username: string) {
  await byUser.reset(`user:${username.toLowerCase()}`)
}
