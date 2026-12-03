import { createHash, randomBytes } from 'node:crypto'

export const TOKEN_PREFIX = 'chr_'

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

/** New API token. Only `hash` and `prefix` are stored; `token` is shown once. */
export function generateToken() {
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url')
  return { token, prefix: token.slice(0, 12), hash: hashToken(token) }
}
