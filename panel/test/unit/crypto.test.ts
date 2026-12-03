import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { seal, unseal } from '../../server/utils/crypto'

beforeAll(() => {
  process.env.CHRONOS_MASTER_KEY = randomBytes(32).toString('base64')
})

describe('seal/unseal', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = seal('hunter2 ✓')
    expect(a.startsWith('enc:v1:')).toBe(true)
    expect(a).not.toContain('hunter2')
    expect(unseal(a)).toBe('hunter2 ✓')
    expect(seal('hunter2 ✓')).not.toBe(a)
  })

  it('rejects tampered ciphertext', () => {
    const s = seal('secret')
    const buf = Buffer.from(s.slice(7), 'base64')
    buf[buf.length - 1]! ^= 1
    expect(() => unseal('enc:v1:' + buf.toString('base64'))).toThrow()
  })

  it('rejects a different key', () => {
    const s = seal('secret')
    process.env.CHRONOS_MASTER_KEY = randomBytes(32).toString('base64')
    expect(() => unseal(s)).toThrow()
  })

  it('refuses a missing key', () => {
    process.env.CHRONOS_MASTER_KEY = ''
    expect(() => seal('x')).toThrow(/CHRONOS_MASTER_KEY/)
  })
})
