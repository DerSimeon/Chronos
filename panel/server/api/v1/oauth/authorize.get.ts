import { AGENT_ELEVATED } from '../../../utils/oauth'

/** Consent page data: who is asking, which scopes and stacks the signed-in user can hand out. Browser session only. */
export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const { req, client } = checkAuthorizeRequest(getQuery(event))
  const grantable = grantableScopes(p.scopes)
  // Clients ask for everything in scopes_supported, so pre-tick only reads (the asked ones, if any); writes are opt-in.
  const asked = (req.scope ?? '').split(' ').filter(Boolean)
  const reads = grantable.filter(s => s.endsWith(':read'))
  return {
    client: { name: client.name, host: new URL(req.redirect_uri).host },
    grantable,
    elevated: grantable.filter(s => (AGENT_ELEVATED as readonly string[]).includes(s)),
    requested: asked.length ? reads.filter(s => asked.includes(s)) : reads,
    restrictedTo: p.resourceIds,
    days: GRANT_DAYS
  }
})
