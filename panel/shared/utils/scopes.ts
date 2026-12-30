export const SCOPES = [
  'server:power', 'server:console', 'server:files:read', 'server:files:write',
  'stack:read', 'stack:create', 'stack:edit', 'stack:deploy', 'stack:secrets', 'stack:delete', 'stack:unsafe',
  'schedule:read', 'schedule:write', 'schedule:run',
  'backup:read', 'backup:create', 'backup:restore', 'backup:delete',
  'template:read', 'template:write',
  'node:read',
  'network:read', 'network:write',
  'database:read', 'database:write', 'database:query',
  'mc:read', 'mc:report',
  'admin:users', 'admin:tokens', 'admin:audit', 'admin:offsite'
] as const

export type Scope = (typeof SCOPES)[number]

/** Admin-level for agents: never advertised or pre-ticked, granted only when the user ticks them and confirms. */
export const AGENT_ELEVATED: readonly Scope[] = ['stack:unsafe', 'stack:secrets', 'database:query', 'admin:users', 'admin:tokens', 'admin:audit', 'admin:offsite']

/** Built-in roles: seeded by the roles migration, can't be deleted. admin can't be edited either. */
export const BUILTIN_ROLES = ['admin', 'operator', 'viewer'] as const
export type BuiltinRole = (typeof BUILTIN_ROLES)[number]

/** Scopes the built-in roles start with (the migration seeds operator and viewer with these; admins edit them later). */
export const DEFAULT_ROLE_SCOPES: Record<BuiltinRole, readonly Scope[]> = {
  admin: SCOPES,
  operator: SCOPES.filter(s => !s.startsWith('admin:') && !s.startsWith('database:') && s !== 'stack:unsafe' && s !== 'template:write' && s !== 'mc:report'),
  viewer: SCOPES.filter(s => s.endsWith(':read') && !s.startsWith('database:'))
}

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s)
}

/** A role's scopes. admin always holds every scope, also ones added by later versions, so it can't lock itself out. */
export function roleScopes(role: { name: string, scopes: readonly string[] }): Scope[] {
  return role.name === 'admin' ? [...SCOPES] : role.scopes.filter(isScope)
}

/** The read scope a scope builds on ("server:files:write" -> "server:files:read", "stack:edit" -> "stack:read"), if any. */
export function readScopeOf(s: string): Scope | undefined {
  // Queries run as a restricted role; database:read (every login, pg backup downloads) must not come along with them.
  if (s === 'database:query') return undefined
  const read = `${s.slice(0, s.lastIndexOf(':'))}:read`
  return read !== s && isScope(read) ? read : undefined
}

/** Scope pickers: ticking a scope also ticks its read scope (changing what you can't list is useless), if the picker offers it. */
export function withReadScopes(scopes: readonly string[], offered: (s: Scope) => boolean): string[] {
  return [...new Set(scopes.flatMap((s) => {
    const read = readScopeOf(s)
    return read && offered(read) ? [s, read] : [s]
  }))]
}

/** Scope pickers: a read scope stays ticked (and locked) while another ticked scope builds on it. */
export const readScopeLocked = (scopes: readonly string[], s: string) => scopes.some(x => x !== s && readScopeOf(x) === s)

/** Scopes a token actually grants: unknown scopes dropped, user tokens capped by the owner's current role scopes. */
export function effectiveScopes(tokenScopes: readonly string[], ownerScopes: readonly Scope[] | null): Scope[] {
  const valid = tokenScopes.filter(isScope)
  return ownerScopes ? valid.filter(s => ownerScopes.includes(s)) : valid
}

/** Scopes in `wanted` the actor does not hold: granting them (role, invite, token) would be privilege escalation. */
export function missingScopes(held: ReadonlySet<Scope> | readonly Scope[], wanted: readonly string[]): string[] {
  const has = (s: string) => held instanceof Set ? held.has(s as Scope) : (held as readonly string[]).includes(s)
  return wanted.filter(s => !isScope(s) || !has(s))
}

/** Matches no stack: the result of narrowing two disjoint stack lists ([] would mean "all stacks"). */
export const NO_RESOURCES = '00000000-0000-0000-0000-000000000000'

/**
 * Combines two stack restrictions (user + token). [] = unrestricted, so the other list wins; two lists intersect,
 * and an empty intersection becomes [NO_RESOURCES] instead of [] (which would grant everything).
 */
export function narrowResources(a: readonly string[], b: readonly string[]): string[] {
  if (!a.length) return [...b]
  if (!b.length) return [...a]
  const both = a.filter(x => b.includes(x))
  return both.length ? both : [NO_RESOURCES]
}

/** true when `restricted` (a principal's resourceIds) covers every id in `ids`. */
export function coversResources(restricted: readonly string[], ids: readonly string[]): boolean {
  return !restricted.length || ids.every(id => restricted.includes(id))
}
