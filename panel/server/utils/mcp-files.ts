import { createHash, randomBytes } from 'node:crypto'
import * as z from 'zod'

/**
 * MCP files extension (`io.modelcontextprotocol/files`, draft, protocol 2026-07-28+): upload_file takes a FileInput.
 * Small files come inline as base64; larger ones go out of band: the tool answers `upload_required` with a target
 * PUT /mcp/uploads/<id>, the bytes land in a hidden chunk temp file next to the target, and the retried call
 * (with requestState) checks them and renames the file into place.
 */
export const FILES_EXT = 'io.modelcontextprotocol/files'
/** Same cap as files/content and files/chunk. */
export const FILE_MAX = 2 * 1024 ** 3
/** Total decoded inline bytes per request (base64 makes it ~11 MiB, under MCP_BODY_MAX). */
export const MAX_INLINE = 8 * 1024 ** 2
/** Upload targets: a transfer should start within this; the requestState lasts long enough for a big transfer and the retry. */
export const TARGET_TTL_MS = 15 * 60_000
export const STATE_TTL_S = 60 * 60
/** HMAC key for requestState (SDK codec); per process, like the pending map it points into. */
export const STATE_KEY = randomBytes(32)

export const fileInputSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().max(255).optional(),
  mimeType: z.string().max(255),
  size: z.number().int().min(0).max(FILE_MAX),
  digest: z.object({ algorithm: z.literal('sha-256'), value: z.string().regex(/^[\w-]{43}$/) }).optional(),
  data: z.string().optional()
}).meta({ 'x-mcp-file': { maxSize: FILE_MAX } })
export type FileInput = z.infer<typeof fileInputSchema>

/** What the request declared under `_meta[clientCapabilities].extensions[FILES_EXT]`: null = not the extension. */
export function filesDeclared(clientCapabilities: unknown): { upload: boolean } | null {
  const ext = (clientCapabilities as { extensions?: Record<string, unknown> } | undefined)?.extensions?.[FILES_EXT]
  return ext && typeof ext === 'object' ? { upload: 'upload' in ext } : null
}

/** Order-independent JSON form, so a retry with reordered members still matches (JSON Schema instance equality). */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v)
}
export const argsHash = (args: unknown) => createHash('sha256').update(canonical(args)).digest('base64url')

/** The hidden temp file files/chunk writes next to the target (writeChunk in server/node/local/files.ts). */
export function chunkTemp(path: string, upload: string) {
  const i = path.lastIndexOf('/')
  return `${path.slice(0, i + 1)}.${path.slice(i + 1)}.chronos-upload-${upload}`
}

export interface PendingUpload {
  /** API token id the target was issued to. */
  principal: string
  stackId: string
  path: string
  area: string
  size: number
  args: string
  targetExpires: number
  stateExpires: number
  /**
   * Pre-signed URL target (create_upload_url): the issuing request's Authorization header, kept in memory only and
   * forwarded to files/chunk, which does the access checks. Never logged or returned.
   */
  bearer?: string
  /** Hex sha-256 the URL upload must match, if the caller gave one. */
  sha256Hex?: string
  /** Set while the PUT runs (targets accept one write), then the result. */
  received?: 'writing' | { bytes: number, sha256: string } | 'failed'
}

// ponytail: in-process map, so one panel process serves both the call and the upload (true today). Shared store if that changes.
const pending = new Map<string, PendingUpload>()

export function issueUpload(p: Omit<PendingUpload, 'targetExpires' | 'stateExpires'>, now = Date.now()) {
  // A URL target has no retry, so it (and the bearer it holds) goes as soon as the URL expires.
  for (const [k, v] of pending) if ((v.bearer ? v.targetExpires : v.stateExpires) < now) pending.delete(k)
  const id = randomBytes(16).toString('base64url')
  pending.set(id, { ...p, targetExpires: now + TARGET_TTL_MS, stateExpires: now + STATE_TTL_S * 1000 })
  return id
}

/**
 * The target, if it may be written now: not expired, not written yet. Marks it as writing. `principal` null = the
 * pre-signed URL route (only targets carrying a bearer; the id is the credential); a principal = the extension's
 * route (only targets without one, issued to that principal). Neither route sees the other's targets.
 */
export function claimTarget(id: string, principal: string | null, now = Date.now()): PendingUpload | 'missing' | 'forbidden' | 'used' {
  const u = pending.get(id)
  if (!u || u.targetExpires < now || (principal === null) !== (u.bearer !== undefined)) return 'missing'
  if (principal !== null && u.principal !== principal) return 'forbidden'
  if (u.received) return 'used'
  u.received = 'writing'
  return u
}

export const isPending = (id: string) => pending.has(id)

/** A URL target is finished (written or failed): forget it and the bearer it holds. */
export const dropUpload = (id: string) => void pending.delete(id)

/** Single use: the retry takes the record out, so a second retry with the same requestState finds nothing. */
export function consumeUpload(id: string, now = Date.now()) {
  const u = pending.get(id)
  pending.delete(id)
  return u && u.stateExpires >= now ? u : undefined
}
