import { createHash, randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Decrypter, generateIdentity, identityToRecipient } from 'age-encryption'
import { backupRecipientsSchema, claimDownload, DOWNLOAD_TTL_MS, encryptStream, isAgeRecipient, issueDownload } from '../../server/utils/backup-download'

const identity = await generateIdentity()
const recipient = await identityToRecipient(identity)

describe('age recipients', () => {
  it.each([
    [recipient, true],
    [recipient.slice(0, -1) + (recipient.endsWith('q') ? 'p' : 'q'), false], // bech32 checksum
    [identity, false], // the secret key is never a recipient
    ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI', false],
    ['age1', false],
    ['age1 ' + recipient.slice(5), false],
    ['', false]
  ])('%s -> %s', (s, ok) => expect(isAgeRecipient(s)).toBe(ok))

  it('trims, lowercases and dedupes; refuses anything else', () => {
    expect(backupRecipientsSchema.parse({ recipients: [` ${recipient.toUpperCase()} `, recipient] })).toEqual({ recipients: [recipient] })
    expect(backupRecipientsSchema.safeParse({ recipients: [identity] }).success).toBe(false)
    expect(backupRecipientsSchema.parse({ recipients: [] })).toEqual({ recipients: [] })
  })
})

describe('download links', () => {
  const d = { stackId: 's', backupId: 'b', bearer: 'Bearer x' }

  it('work once, and the bearer is gone after', () => {
    const { token } = issueDownload(d)
    expect(claimDownload(token)).toMatchObject({ ...d, used: false })
    expect(claimDownload(token)).toBe('gone')
  })

  it('a folder link carries only its folder, a backup link only its backup', () => {
    const folder = { path: 'data/world', area: 'volumes' as const }
    const f = claimDownload(issueDownload({ stackId: 's', folder, bearer: 'Bearer x' }).token)
    expect(f).toMatchObject({ stackId: 's', folder })
    expect(f).not.toHaveProperty('backupId')
    expect(claimDownload(issueDownload(d).token)).not.toHaveProperty('folder')
  })

  it('expire after 15 minutes', () => {
    const now = Date.now()
    const { token, expiresAt } = issueDownload(d, now)
    expect(expiresAt.getTime()).toBe(now + DOWNLOAD_TTL_MS)
    expect(claimDownload(token, now + DOWNLOAD_TTL_MS + 1)).toBe('gone')
  })

  it('unknown tokens are missing', () => {
    expect(claimDownload('nope')).toBe('missing')
  })
})

describe('encryptStream', () => {
  it('round trip: the key holder gets the same bytes, and the announced size is exact', async () => {
    const other = await identityToRecipient(await generateIdentity())
    const plain = randomBytes(200 * 1024 + 7) // several 64 KiB STREAM chunks
    const out = await encryptStream(Readable.from([plain.subarray(0, 1000), plain.subarray(1000)]), plain.length, [recipient, other])
    const cipher = Buffer.from(await new Response(out.stream).arrayBuffer())
    expect(cipher.length).toBe(out.size)
    expect(cipher.includes(plain.subarray(0, 64))).toBe(false)

    const dec = new Decrypter()
    dec.addIdentity(identity)
    const back = await dec.decrypt(new Uint8Array(cipher))
    expect(createHash('sha256').update(back).digest('hex')).toBe(createHash('sha256').update(plain).digest('hex'))
  })
})
