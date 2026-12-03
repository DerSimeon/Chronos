import path from 'node:path'

/**
 * SFTP login: `<username>.<stack-slug>` plus the panel password, or an API token (chr_...) as the
 * password. Usernames may contain dots, slugs never do, so the stack is whatever follows the last dot.
 */
export function parseSftpUsername(login: string): { username: string, slug: string } | null {
  const i = login.lastIndexOf('.')
  if (i < 1 || i === login.length - 1) return null
  const slug = login.slice(i + 1)
  if (!/^[a-z0-9-]+$/.test(slug)) return null
  return { username: login.slice(0, i), slug }
}

export interface SftpCandidate {
  disabled: boolean
  scopes: ReadonlySet<Scope>
  /** Empty = not restricted. */
  resourceIds: readonly string[]
}

/** What the login may do on the stack: null = refuse the login. Pure, so the table test covers it. */
export function sftpAccess(c: SftpCandidate | null, stackId: string): 'read' | 'write' | null {
  if (!c || c.disabled) return null
  if (c.resourceIds.length && !c.resourceIds.includes(stackId)) return null
  if (!c.scopes.has('server:files:read')) return null
  return c.scopes.has('server:files:write') ? 'write' : 'read'
}

export interface SftpSession {
  stack: { id: string, slug: string, nodeId: string }
  access: 'read' | 'write'
  actor: { type: 'user' | 'token', id: string, name: string }
}

// Same timing for unknown users as for wrong passwords.
let dummyHash: Promise<string> | undefined

/** Checks one login attempt. Returns null on any failure; never says which part was wrong. */
export async function sftpLogin(login: string, password: string): Promise<SftpSession | null> {
  const parsed = parseSftpUsername(login)
  const db = usePrisma()
  const stack = parsed ? await db.stack.findUnique({ where: { slug: parsed.slug }, select: { id: true, slug: true, nodeId: true } }) : null

  if (password.startsWith(TOKEN_PREFIX)) {
    const t = await db.apiToken.findUnique({ where: { hash: hashToken(password) }, include: { user: true, serviceAccount: true } })
    const owner = t?.user ?? t?.serviceAccount
    const live = t && !t.revokedAt && !(t.expiresAt && t.expiresAt < new Date()) && owner
    // A user token only logs in under its owner's name, so the login line still says who it is.
    const nameOk = t?.user ? t.user.username === parsed?.username : true
    if (!stack || !live || !nameOk) return null
    const access = sftpAccess({ disabled: !!owner.disabledAt, scopes: new Set(effectiveScopes(t.scopes, t.user?.role ?? null)), resourceIds: t.resourceIds }, stack.id)
    const name = `${t.user ? t.user.username : `sa:${t.serviceAccount!.name}`}/${t.name}`
    return access ? { stack, access, actor: { type: 'token', id: t.id, name } } : null
  }

  if (!authMethods().password) return null
  const user = parsed ? await db.user.findUnique({ where: { username: parsed.username } }) : null
  dummyHash ??= hashPassword('dummy-password-for-timing')
  const ok = await verifyPassword(user?.passwordHash ?? await dummyHash, password)
  if (!stack || !user?.passwordHash || !ok) return null
  const access = sftpAccess({ disabled: !!user.disabledAt, scopes: new Set(ROLE_SCOPES[user.role]), resourceIds: [] }, stack.id)
  return access ? { stack, access, actor: { type: 'user', id: user.id, name: user.username } } : null
}

/**
 * Failed logins per IP: after `max` failures in `windowMs`, further attempts are refused without
 * checking. ponytail: in-memory, per process; fine for one panel process.
 */
export function createLoginLimiter(max = 10, windowMs = 10 * 60_000, now = () => Date.now()) {
  const fails = new Map<string, number[]>()
  const recent = (ip: string) => (fails.get(ip) ?? []).filter(t => now() - t < windowMs)
  return {
    blocked: (ip: string) => recent(ip).length >= max,
    fail(ip: string) {
      fails.set(ip, [...recent(ip), now()])
    }
  }
}

/** Maps SFTP paths (absolute, "/" = the stack's volumes/) to the driver's relative paths. `..` stops at "/". */
export function toRel(p: string) {
  return path.posix.resolve('/', p.replace(/\\/g, '/')).slice(1)
}
