import type { H3Event } from 'h3'
import { isMcpInternal, MCP_IP_HEADER } from './oauth'

interface AuditInput {
  action: string
  result?: 'ok' | 'denied' | 'error'
  resourceType?: string
  resourceId?: string
  detail?: Record<string, unknown>
  /** Defaults to the request's principal. */
  actor?: { type: string, id?: string, name?: string }
  /** For events without a request (SFTP). */
  ip?: string
}

export async function audit(event: H3Event | null, e: AuditInput) {
  const p = event?.context.principal as Principal | null | undefined
  // Tools on /mcp reach the REST handlers in-process: mark the entry and keep the agent's IP.
  const mcp = !!event && isMcpInternal(event)
  await usePrisma().auditEvent.create({
    data: {
      actorType: e.actor?.type ?? p?.type ?? 'anonymous',
      actorId: e.actor?.id ?? p?.id,
      actorName: e.actor?.name ?? p?.name,
      action: e.action,
      result: e.result ?? 'ok',
      resourceType: e.resourceType,
      resourceId: e.resourceId,
      ip: mcp ? getHeader(event, MCP_IP_HEADER) ?? 'unknown' : event ? clientIp(event) : e.ip,
      detail: (mcp ? { ...e.detail, via: 'mcp' } : e.detail) as object | undefined
    }
  })
  // GETs that audit (downloads, OAuth callbacks) change nothing a page shows; skipping them also means a refetch can never trigger another.
  if ((e.result ?? 'ok') === 'ok' && event?.method !== 'GET') notifyChange()
}
