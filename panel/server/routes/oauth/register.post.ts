import * as z from 'zod'

const body = z.object({
  client_name: z.string().trim().min(1).max(80).default('MCP client'),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  token_endpoint_auth_method: z.literal('none').default('none'),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).optional(),
  response_types: z.array(z.literal('code')).optional()
})

/**
 * RFC 7591 Dynamic Client Registration, public clients only. Stores nothing (the signed client id carries the
 * registration), so it needs no audit and can't be used to fill the database. Public.
 */
export default defineEventHandler(async (event) => {
  const r = body.safeParse(await readBody(event).catch(() => null))
  if (!r.success) return oauthError(event, 'invalid_client_metadata', r.error.issues[0]?.message)
  const bad = r.data.redirect_uris.find(u => !validRedirectUri(u))
  if (bad) return oauthError(event, 'invalid_redirect_uri', 'redirect_uris must be https, or http to 127.0.0.1 / localhost')
  setResponseStatus(event, 201)
  return {
    client_id: encodeClientId({ name: r.data.client_name, redirectUris: r.data.redirect_uris }),
    client_name: r.data.client_name,
    redirect_uris: r.data.redirect_uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code']
  }
})
