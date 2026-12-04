/** RFC 9728: where MCP clients learn which authorization server signs them in for /mcp. Public. */
export default defineEventHandler(() => ({
  resource: mcpResource(),
  authorization_servers: [publicUrl()],
  scopes_supported: AGENT_SCOPES,
  bearer_methods_supported: ['header'],
  resource_name: 'Chronos'
}))
