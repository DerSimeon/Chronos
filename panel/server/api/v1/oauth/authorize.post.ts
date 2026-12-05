import * as z from 'zod'
import { elevatedUnconfirmed, GRANT_DAYS } from '../../../utils/oauth'

const body = z.object({
  request: z.record(z.string(), z.string()),
  approve: z.boolean(),
  scopes: z.array(z.string()).default([]),
  resourceIds: resourceIdsSchema.default([]),
  confirmElevated: z.boolean().default(false),
  days: z.number().int().refine(d => (GRANT_DAYS as readonly number[]).includes(d)).default(30)
})

/** The user's decision on the consent page. Returns the URL to send the browser to (code or access_denied). */
export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const b = await readValidatedBody(event, body.parse)
  const { req, client } = await checkAuthorizeRequest(b.request)
  if (!b.approve) {
    await audit(event, { action: 'oauth.authorize', result: 'denied', detail: { client: client.name, reason: 'user_denied' } })
    return { redirect: authorizeRedirect(req, { error: 'access_denied' }) }
  }
  const grantable = grantableScopes(p.scopes)
  const bad = b.scopes.filter(s => !(grantable as string[]).includes(s))
  if (bad.length || !b.scopes.length) {
    throw createError({ statusCode: 422, statusMessage: bad.length ? `Scopes not allowed: ${bad.join(', ')}` : 'Pick at least one permission', data: { code: 'invalid_scopes' } })
  }
  if (elevatedUnconfirmed(b.scopes, b.confirmElevated)) {
    throw createError({ statusCode: 422, statusMessage: 'Admin-level permissions need confirmation', data: { code: 'confirm_elevated' } })
  }
  await assertCanGrantStacks(event, p, b.resourceIds)
  const code = issueCode({
    clientId: req.client_id, clientName: client.name, redirectUri: req.redirect_uri, challenge: req.code_challenge,
    userId: p.id, scopes: b.scopes as Scope[], resourceIds: b.resourceIds, days: b.days
  })
  await audit(event, { action: 'oauth.authorize', detail: { client: client.name, host: new URL(req.redirect_uri).host, scopes: b.scopes, resourceIds: b.resourceIds, days: b.days } })
  return { redirect: authorizeRedirect(req, { code }) }
})
