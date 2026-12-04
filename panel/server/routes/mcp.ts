import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import * as z from 'zod'

/**
 * MCP server for agents (Streamable HTTP, stateless, JSON responses). Bearer tokens only: an agent signed in through
 * /oauth/authorize, or a manual API token. No session cookies, so no cross-site requests.
 *
 * Access checks: every tool calls the panel's own REST handler in-process with the caller's token, so scopes, stack
 * limits, file path guards and audit entries are exactly those of the HTTP API.
 */
export default defineEventHandler(async (event) => {
  const p = await getPrincipal(event)
  if (p?.type !== 'token') {
    setResponseHeader(event, 'www-authenticate', `Bearer resource_metadata="${publicUrl()}/.well-known/oauth-protected-resource"`)
    throw createError({ statusCode: 401, statusMessage: 'Sign in with an MCP client or send an API token', data: { code: 'unauthorized' } })
  }
  const headers = { authorization: getHeader(event, 'authorization')!, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_KEY }
  const server = mcpServer(<T>(path: string, opts: { query?: Record<string, unknown>, responseType?: 'text' | 'arrayBuffer' } = {}) =>
    $fetch<T>(path, { ...opts, headers } as never) as Promise<T>)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  return transport.handleRequest(toWebRequest(event))
})

type Api = <T>(path: string, opts?: { query?: Record<string, unknown>, responseType?: 'text' | 'arrayBuffer' }) => Promise<T>
interface StackDto { id: string, slug: string, name: string, compose?: string }

const READ_MAX = 256 * 1024
const json = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] })
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
const readOnly = { readOnlyHint: true, openWorldHint: false }
const stackArg = z.string().describe('Stack name, slug or id')
/** Stacks without their compose file: agents read files on purpose, not in every listing. */
const brief = <T extends { compose?: unknown }>({ compose: _, ...s }: T) => s

/** REST errors become tool errors the agent can read (403 = the sign-in lacks the scope or the stack). */
function tool<A>(fn: (args: A) => Promise<ReturnType<typeof text>>) {
  return async (args: A) => {
    try {
      return await fn(args)
    } catch (e) {
      const err = e as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string }, message?: string }
      return { isError: true, ...text(`${err.statusCode ?? 'error'}: ${err.data?.statusMessage ?? err.statusMessage ?? err.message ?? 'failed'}`) }
    }
  }
}

function mcpServer(api: Api) {
  const server = new McpServer({ name: 'chronos', version: '1.0.0' })
  const findStack = async (ref: string) => {
    const stacks = await api<StackDto[]>('/api/v1/stacks')
    const s = stacks.find(x => x.id === ref || x.slug === ref || x.name.toLowerCase() === ref.toLowerCase())
    if (!s) throw Object.assign(new Error(`No stack "${ref}" (or no access to it). Stacks: ${stacks.map(x => x.name).join(', ') || 'none'}`), { statusCode: 404 })
    return s
  }

  server.registerTool('list_stacks', {
    title: 'List stacks',
    description: 'Stacks this sign-in can see, with their state (running/stopped containers).',
    annotations: readOnly
  }, tool(async () => json({ stacks: (await api<StackDto[]>('/api/v1/stacks')).map(brief), status: await api('/api/v1/status') })))

  server.registerTool('stack_status', {
    title: 'Stack status',
    description: 'Containers of one stack (state, status, ports) and its recent CPU/memory samples.',
    inputSchema: { stack: stackArg },
    annotations: readOnly
  }, tool(async ({ stack }: { stack: string }) => {
    const s = await findStack(stack)
    const usage = await api<Record<string, unknown>>('/api/v1/usage')
    return json({ stack: brief(s), containers: await api(`/api/v1/stacks/${s.id}/ps`), usage: usage[s.id] ?? null })
  }))

  server.registerTool('service_logs', {
    title: 'Service logs',
    description: 'Last lines of a service\'s container log.',
    inputSchema: { stack: stackArg, service: z.string().describe('Compose service name'), lines: z.number().int().min(1).max(1000).default(100) },
    annotations: readOnly
  }, tool(async ({ stack, service, lines }: { stack: string, service: string, lines: number }) => {
    const s = await findStack(stack)
    const sse = await api<string>(`/api/v1/stacks/${s.id}/services/${encodeURIComponent(service)}/logs`, { query: { tail: lines, follow: 'false' }, responseType: 'text' })
    return text(sse.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n') || '(no output)')
  }))

  server.registerTool('list_files', {
    title: 'List files',
    description: 'Entries of a directory under the stack\'s volumes/ folder ("" = the top).',
    inputSchema: { stack: stackArg, path: z.string().default('') },
    annotations: readOnly
  }, tool(async ({ stack, path }: { stack: string, path: string }) => {
    const s = await findStack(stack)
    return json(await api(`/api/v1/stacks/${s.id}/files`, { query: { path } }))
  }))

  server.registerTool('read_file', {
    title: 'Read file',
    description: `A text file under the stack's volumes/ folder (up to ${READ_MAX / 1024} KiB).`,
    inputSchema: { stack: stackArg, path: z.string().min(1) },
    annotations: readOnly
  }, tool(async ({ stack, path }: { stack: string, path: string }) => {
    const s = await findStack(stack)
    const buf = Buffer.from(await api<ArrayBuffer>(`/api/v1/stacks/${s.id}/files/content`, { query: { path }, responseType: 'arrayBuffer' }))
    if (buf.subarray(0, 8000).includes(0)) return text(`(binary file, ${buf.length} bytes)`)
    return text(buf.length > READ_MAX ? `${buf.subarray(0, READ_MAX).toString('utf8')}\n… (cut at ${READ_MAX} of ${buf.length} bytes)` : buf.toString('utf8'))
  }))

  server.registerTool('list_backups', {
    title: 'List backups',
    description: 'Backups of one stack, newest first.',
    inputSchema: { stack: stackArg },
    annotations: readOnly
  }, tool(async ({ stack }: { stack: string }) => {
    const s = await findStack(stack)
    return json(await api(`/api/v1/stacks/${s.id}/backups`))
  }))

  server.registerTool('list_schedules', {
    title: 'List schedules',
    description: 'Scheduled actions (restart, command, backup, ...) across the visible stacks, soonest first.',
    annotations: readOnly
  }, tool(async () => json(await api('/api/v1/schedules'))))

  return server
}
