/**
 * Browser-based MCP clients (e.g. the MCP Inspector) call discovery, registration, token and /mcp cross-origin.
 * These take no cookies (bearer tokens or nothing), so any origin may read them.
 */
const OPEN = /^\/(?:\.well-known\/oauth-|oauth\/(?:register|token)(?:\?|$)|mcp(?:[/?]|$))/

export default defineEventHandler((event) => {
  if (!OPEN.test(event.path)) return
  setResponseHeaders(event, {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
    'access-control-expose-headers': 'www-authenticate, mcp-session-id'
  })
  if (event.method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return ''
  }
})
