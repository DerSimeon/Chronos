import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'
import type { PendingUpload } from './mcp-files'

/**
 * Streams a PUT body for a claimed upload target into the hidden chunk temp file through files/chunk (path guard,
 * scope, stack access, all with `authorization`), never more than the declared size, hashing on the way. On any
 * failure the temp file is deleted, the target marked failed, and a 4xx thrown. Shared by the files extension's
 * target (/mcp/uploads/<id>) and pre-signed URLs (/uploads/<id>).
 */
export async function receiveUpload(event: H3Event, id: string, u: PendingUpload, authorization: string) {
  const headers = { authorization, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_KEY, [MCP_IP_HEADER]: clientIp(event) }
  if (Number(getHeader(event, 'content-length') ?? 0) > u.size) {
    u.received = 'failed'
    throw createError({ statusCode: 413, statusMessage: 'Larger than the declared size', data: { code: 'too_large' } })
  }
  const hash = createHash('sha256')
  let bytes = 0
  const body = (getRequestWebStream(event) ?? new Blob([]).stream()).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(c, ctl) {
      bytes += c.length
      if (bytes > u.size) throw new Error('Larger than the declared size')
      hash.update(c)
      ctl.enqueue(c)
    }
  }))
  try {
    await $fetch(`/api/v1/stacks/${u.stackId}/files/chunk`, {
      method: 'PUT',
      query: { path: u.path, area: u.area, upload: id, offset: 0, last: '0' },
      body,
      duplex: 'half',
      headers: { ...headers, 'content-type': 'application/octet-stream' }
    } as never)
    if (bytes !== u.size) throw createError({ statusCode: 400, statusMessage: `Got ${bytes} bytes, declared ${u.size}`, data: { code: 'size_mismatch' } })
  } catch (e) {
    u.received = 'failed'
    await discardUpload(id, u, authorization, event)
    const err = e as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string } }
    throw createError({ statusCode: err.statusCode && err.statusCode < 500 ? err.statusCode : 400, statusMessage: err.data?.statusMessage ?? err.statusMessage ?? 'Upload failed', data: { code: 'upload_failed' } })
  }
  return { bytes, sha256: hash.digest() }
}

/** Drops what was written for a target (too many bytes, aborted transfer, failed check). */
export async function discardUpload(id: string, u: PendingUpload, authorization: string, event: H3Event) {
  await $fetch(`/api/v1/stacks/${u.stackId}/files`, { method: 'DELETE', query: { path: chunkTemp(u.path, id), area: u.area }, headers: { authorization, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_KEY, [MCP_IP_HEADER]: clientIp(event) } }).catch(() => {})
}
