import type { H3Event } from 'h3'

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
  await usePrisma().auditEvent.create({
    data: {
      actorType: e.actor?.type ?? p?.type ?? 'anonymous',
      actorId: e.actor?.id ?? p?.id,
      actorName: e.actor?.name ?? p?.name,
      action: e.action,
      result: e.result ?? 'ok',
      resourceType: e.resourceType,
      resourceId: e.resourceId,
      ip: event ? getRequestIP(event) : e.ip,
      detail: e.detail as object | undefined
    }
  })
}
