import type { H3Event } from 'h3'
import * as z from 'zod'
import type { Principal } from './principal'

export const roleNameSchema = z.string().trim().min(2).max(32).regex(/^[a-z][a-z0-9-]*$/, 'Lowercase letters, digits and -, starting with a letter')
export const roleScopesSchema = z.array(z.string().refine(isScope, 'Unknown scope')).max(SCOPES.length)
  .transform(s => [...new Set(s)] as Scope[])
/** Stack ids a user or invite is limited to; [] = all stacks. */
export const resourceIdsSchema = z.array(z.uuid()).max(500).transform(ids => [...new Set(ids)])

/** 403 unless the actor holds every scope in `scopes`: nobody hands out more than they have (role, invite, user). */
export async function assertCanGrant(event: H3Event, p: Principal, scopes: readonly string[]) {
  const bad = missingScopes(p.scopes, scopes)
  if (!bad.length) return
  await audit(event, { action: 'access.denied', result: 'denied', detail: { reason: 'grant_exceeds_own', scopes: bad, path: event.path } })
  throw createError({ statusCode: 403, statusMessage: `You can't grant scopes you don't have: ${bad.join(', ')}`, data: { code: 'cannot_grant', scopes: bad } })
}

/**
 * Stack access an actor may hand out: an actor limited to some stacks can only grant a subset of them, never "all".
 * Also 422 for ids that are no stack.
 */
export async function assertCanGrantStacks(event: H3Event, p: Principal, ids: readonly string[], checkExist = true) {
  if (p.resourceIds.length && (!ids.length || !coversResources(p.resourceIds, ids))) {
    await audit(event, { action: 'access.denied', result: 'denied', detail: { reason: 'grant_exceeds_own_stacks', path: event.path } })
    throw createError({ statusCode: 403, statusMessage: 'You can only grant access to stacks you can access yourself', data: { code: 'cannot_grant' } })
  }
  if (!ids.length || !checkExist) return
  const found = await usePrisma().stack.count({ where: { id: { in: [...ids] } } })
  if (found !== ids.length) throw createError({ statusCode: 422, statusMessage: 'Unknown stack id', data: { code: 'invalid_stacks' } })
}

/**
 * Changing, disabling or deleting a user (or resetting their password) needs everything that user holds: else a
 * weaker admin could take over a stronger account.
 */
export async function assertCanManageUser(event: H3Event, p: Principal, user: { role: string, resourceIds: string[] }) {
  await assertCanGrant(event, p, roleScopes(await findRole(user.role)))
  await assertCanGrantStacks(event, p, user.resourceIds, false) // may list deleted stacks
}

export async function findRole(name: string) {
  const r = await usePrisma().role.findUnique({ where: { name }, include: { _count: { select: { users: true, invites: { where: { usedAt: null } } } } } })
  if (!r) throw createError({ statusCode: 422, statusMessage: `Unknown role ${name}`, data: { code: 'invalid_role' } })
  return r
}

export function toRoleDto(r: { name: string, description: string, scopes: string[], builtin: boolean, _count: { users: number } }) {
  return { name: r.name, description: r.description, scopes: roleScopes(r), builtin: r.builtin, locked: r.name === 'admin', userCount: r._count.users }
}
