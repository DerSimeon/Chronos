import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import type { IncomingMessage } from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'

const MAX_REDIRECTS = 5
const refuse = (statusMessage: string, code = 'url_refused') => createError({ statusCode: 400, statusMessage, data: { code } })

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void
/**
 * DNS for downloads: every address the name resolves to must be public, and the connection uses one of exactly those
 * (passed back to the socket), so a second lookup (DNS rebinding) can never point it somewhere else.
 */
function publicLookup(host: string, opts: { all?: boolean }, cb: LookupCb) {
  dnsLookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err, [])
    if (!addrs.length || addrs.some(a => !isPublicIp(a.address))) {
      return cb(Object.assign(new Error(`${host} resolves to a private or reserved address`), { code: 'EPRIVATE' }), [])
    }
    if (opts.all) cb(null, addrs)
    else cb(null, addrs[0]!.address, addrs[0]!.family)
  })
}

function get(url: URL) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = https.get(url, { lookup: publicLookup as never, timeout: 30_000, headers: { 'user-agent': 'Chronos', 'accept': '*/*' } }, resolve)
    // Idle timeout (no bytes for 30 s), not a limit on the whole download.
    req.on('timeout', () => req.destroy(Object.assign(new Error('The server stopped answering'), { code: 'ETIMEDOUT' })))
    req.on('error', reject)
  })
}

/** Checks a URL before a download job starts: https, no credentials, and a literal IP must be public. */
export function checkDownloadUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw refuse('Not a valid URL')
  }
  if (url.protocol !== 'https:') throw refuse('Only https URLs can be downloaded')
  if (url.username || url.password) throw refuse('URLs with a user name or password are not allowed')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  // Node skips the lookup for literal IPs, so check them here.
  if (isIP(host) && !isPublicIp(host)) throw refuse(`${host} is a private or reserved address`, 'url_private')
  return url
}

/** The URL without query and fragment (they may carry tokens): for logs and the audit trail. */
export const shownUrl = (u: URL) => `${u.origin}${u.pathname}`

/**
 * Opens an https download, following up to 5 redirects (each one checked like the first). Returns the body as a web
 * stream and the announced size (null if unknown).
 */
export async function openDownload(raw: string): Promise<{ stream: ReadableStream<Uint8Array>, size: number | null, url: URL }> {
  let url = checkDownloadUrl(raw)
  for (let hop = 0; ; hop++) {
    const res = await get(url)
    const status = res.statusCode ?? 0
    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume()
      if (hop >= MAX_REDIRECTS) throw new Error('Too many redirects')
      url = checkDownloadUrl(new URL(res.headers.location, url).toString())
      continue
    }
    if (status !== 200) {
      res.resume()
      throw new Error(`Download failed: HTTP ${status}`)
    }
    const size = Number(res.headers['content-length'])
    return { stream: Readable.toWeb(res) as ReadableStream<Uint8Array>, size: Number.isFinite(size) && size >= 0 ? size : null, url }
  }
}
