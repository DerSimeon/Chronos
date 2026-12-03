export const SCOPES = [
  'server:power', 'server:console', 'server:files:read', 'server:files:write',
  'stack:read', 'stack:create', 'stack:edit', 'stack:deploy', 'stack:secrets', 'stack:delete', 'stack:unsafe',
  'schedule:read', 'schedule:write', 'schedule:run',
  'backup:read', 'backup:create', 'backup:restore', 'backup:delete',
  'template:read', 'template:write',
  'node:read',
  'admin:users', 'admin:tokens', 'admin:audit', 'admin:offsite'
] as const

export type Scope = (typeof SCOPES)[number]

export const ROLES = ['admin', 'operator', 'viewer'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_SCOPES: Record<Role, readonly Scope[]> = {
  admin: SCOPES,
  operator: SCOPES.filter(s => !s.startsWith('admin:') && s !== 'stack:unsafe' && s !== 'template:write'),
  viewer: SCOPES.filter(s => s.endsWith(':read'))
}

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s)
}

/** Scopes a token actually grants: unknown scopes dropped, user tokens capped by the owner's current role. */
export function effectiveScopes(tokenScopes: readonly string[], ownerRole: Role | null): Scope[] {
  const valid = tokenScopes.filter(isScope)
  return ownerRole ? valid.filter(s => ROLE_SCOPES[ownerRole].includes(s)) : valid
}
