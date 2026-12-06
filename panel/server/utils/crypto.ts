import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const PREFIX = 'enc:v1:'

export function masterKey() {
  const key = Buffer.from(process.env.CHRONOS_MASTER_KEY ?? '', 'base64')
  if (key.length !== 32) throw new Error('[chronos] CHRONOS_MASTER_KEY must be 32 bytes, base64 (openssl rand -base64 32)')
  return key
}

/** Throws at startup if the master key is missing or malformed. */
export function assertMasterKey() {
  masterKey()
}

/** AES-256-GCM. Output: enc:v1:base64(iv[12] | tag[16] | ciphertext). */
export function seal(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64')
}

export function unseal(sealed: string): string {
  if (!sealed.startsWith(PREFIX)) throw new Error('Not a sealed value')
  const buf = Buffer.from(sealed.slice(PREFIX.length), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', masterKey(), buf.subarray(0, 12))
  decipher.setAuthTag(buf.subarray(12, 28))
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8')
}
