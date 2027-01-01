import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import { Readable } from 'node:stream'
import { Encrypter } from 'age-encryption'
import * as z from 'zod'
import type { FileArea } from '../node/driver'

/**
 * One-time downloads: encrypted backups (create_download_url) and folders (create_folder_download_url, see
 * folder-download.ts). The link carries a random token, only its sha256 is
 * kept (in memory, like upload URLs; a panel restart drops open links). The bearer of the MCP request that made the
 * link is kept with it, so the download re-checks every right as that principal (token revoked = link dead).
 */

export const DOWNLOAD_TTL_MS = 15 * 60_000

/** True for an age public key the encrypter accepts (X25519 `age1...`, or the post-quantum `age1pq1...`). */
export function isAgeRecipient(s: string) {
  if (!/^age1[02-9ac-hj-np-z]+$/.test(s)) return false
  try {
    new Encrypter().addRecipient(s)
    return true
  } catch {
    return false
  }
}

export const backupRecipientsSchema = z.object({
  recipients: z.array(z.string().trim().toLowerCase().refine(isAgeRecipient, 'Not an age public key (age1...)')).max(20)
    .transform(list => [...new Set(list)])
})

/** What a link gives out: a backup (always age-encrypted) or a folder of the stack's files (plain tar.gz). */
export type DownloadTarget = { backupId: string } | { folder: { path: string, area: FileArea } }
export type DownloadRequest = { stackId: string, bearer: string } & DownloadTarget
export type PendingDownload = DownloadRequest & { expires: number, used: boolean }

const pending = new Map<string, PendingDownload>()
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')

export function issueDownload(d: DownloadRequest, now = Date.now()) {
  for (const [k, v] of pending) if (v.expires < now) pending.delete(k)
  const token = randomBytes(32).toString('base64url')
  pending.set(hashOf(token), { ...d, expires: now + DOWNLOAD_TTL_MS, used: false })
  return { token, expiresAt: new Date(now + DOWNLOAD_TTL_MS) }
}

/** Takes the link: single use, so a second call (or one after expiry) gets 'gone'; an unknown token 'missing'. */
export function claimDownload(token: string, now = Date.now()): PendingDownload | 'gone' | 'missing' {
  const d = pending.get(hashOf(token))
  if (!d) return 'missing'
  if (d.used || d.expires < now) return 'gone'
  const claimed = { ...d }
  // Stays listed until it expires (so a second use reads 'gone'), without the bearer.
  d.used = true
  d.bearer = ''
  return claimed
}

/** The backup file age-encrypted to every recipient, streamed (STREAM chunks of 64 KiB, never the whole file). */
export async function encryptStream(input: NodeJS.ReadableStream, size: number, recipients: string[]) {
  const e = new Encrypter()
  for (const r of recipients) e.addRecipient(r)
  const out = await e.encrypt(Readable.toWeb(input as Readable) as ReadableStream<Uint8Array>)
  return { stream: out, size: out.size(size) }
}

/**
 * What both the link and its download require on top of backup:read: database:read for pg backups (every database
 * and the logins' password hashes), a finished backup, and at least one recipient (never plaintext this way).
 */
export async function assertEncryptable(event: H3Event, stack: { id: string, backupRecipients: string[] }, backup: { kind: string, status: string, offsiteOnly: boolean }) {
  if (backup.kind === 'pg') await requireScope(event, 'database:read', stack.id)
  if (backup.status !== 'ok') throw createError({ statusCode: 409, statusMessage: 'Backup is not complete', data: { code: 'not_ready' } })
  assertLocalFile(backup)
  if (!stack.backupRecipients.length) throw createError({ statusCode: 409, statusMessage: 'This stack has no age recipient for encrypted downloads; ask an admin to set one first (stack configuration, Backup recipients)', data: { code: 'no_recipients' } })
}
