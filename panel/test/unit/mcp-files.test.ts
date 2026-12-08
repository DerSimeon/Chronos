import { describe, expect, it } from 'vitest'
import { argsHash, canonical, chunkTemp, claimTarget, consumeUpload, dropUpload, isPending, fileInputSchema, FILES_EXT, filesDeclared, issueUpload, STATE_TTL_S, TARGET_TTL_MS } from '../../server/utils/mcp-files'

describe('filesDeclared', () => {
  it.each([
    ['no capabilities', undefined, null],
    ['other extension', { extensions: { 'x/y': {} } }, null],
    ['inline only', { extensions: { [FILES_EXT]: {} } }, { upload: false }],
    ['upload', { extensions: { [FILES_EXT]: { upload: {} } } }, { upload: true }],
    ['not an object', { extensions: { [FILES_EXT]: true } }, null]
  ])('%s', (_n, caps, want) => expect(filesDeclared(caps)).toEqual(want))
})

describe('FileInput', () => {
  const base = { id: 'f', mimeType: 'text/plain', size: 3 }
  it.each([
    ['minimal', base, true],
    ['with digest', { ...base, digest: { algorithm: 'sha-256', value: 'A'.repeat(43) } }, true],
    ['empty id', { ...base, id: '' }, false],
    ['id too long', { ...base, id: 'x'.repeat(129) }, false],
    ['negative size', { ...base, size: -1 }, false],
    ['over the cap', { ...base, size: 3 * 1024 ** 3 }, false],
    ['other digest algorithm', { ...base, digest: { algorithm: 'md5', value: 'A'.repeat(43) } }, false],
    ['digest not base64url', { ...base, digest: { algorithm: 'sha-256', value: '+'.repeat(43) } }, false]
  ])('%s', (_n, v, ok) => expect(fileInputSchema.safeParse(v).success).toBe(ok))
  it('carries x-mcp-file into the JSON schema', () => {
    expect((fileInputSchema.toJSONSchema() as Record<string, unknown>)['x-mcp-file']).toEqual({ maxSize: 2 * 1024 ** 3 })
  })
})

describe('argument binding', () => {
  it('ignores member order, not values', () => {
    expect(canonical({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'x' } })).toBe(canonical({ a: { c: 'x', d: [1, { x: 1, y: 2 }] }, b: 1 }))
    expect(argsHash({ path: 'a', size: 1 })).not.toBe(argsHash({ path: 'b', size: 1 }))
    expect(argsHash([1, 2])).not.toBe(argsHash([2, 1]))
  })
})

describe('upload targets', () => {
  const issue = (now: number) => issueUpload({ principal: 'tok-a', stackId: 's', path: 'a/b.zip', area: 'volumes', size: 5, args: 'h' }, now)
  it('one write, by the issuing principal, before the target expires', () => {
    const t = 1_000_000
    const id = issue(t)
    expect(id).toMatch(/^[\w-]{8,64}$/)
    expect(claimTarget(id, 'tok-b', t)).toBe('forbidden')
    expect(claimTarget('nope', 'tok-a', t)).toBe('missing')
    expect(claimTarget(id, 'tok-a', t)).toMatchObject({ received: 'writing' })
    expect(claimTarget(id, 'tok-a', t)).toBe('used')
    expect(claimTarget(issue(t), 'tok-a', t + TARGET_TTL_MS + 1)).toBe('missing')
  })
  it('requestState record is used once and expires', () => {
    const t = 2_000_000
    const id = issue(t)
    expect(consumeUpload(id, t)).toMatchObject({ path: 'a/b.zip' })
    expect(consumeUpload(id, t)).toBeUndefined()
    const late = issue(t)
    expect(consumeUpload(late, t + STATE_TTL_S * 1000 + 1)).toBeUndefined()
  })
  it('URL targets: only the URL route (no principal) claims them, never the extension route, and the other way round', () => {
    const t = 3_000_000
    const url = issueUpload({ principal: 'tok-a', stackId: 's', path: 'a/c.jar', area: 'volumes', size: 5, args: '', bearer: 'Bearer x' }, t)
    const ext = issue(t)
    expect(claimTarget(url, 'tok-a', t)).toBe('missing')
    expect(claimTarget(ext, null, t)).toBe('missing')
    expect(claimTarget(url, null, t)).toMatchObject({ path: 'a/c.jar', received: 'writing' })
    expect(claimTarget(url, null, t)).toBe('used')
    dropUpload(url)
    expect(claimTarget(url, null, t)).toBe('missing')
    const late = issueUpload({ principal: 'tok-a', stackId: 's', path: 'a/d.jar', area: 'volumes', size: 5, args: '', bearer: 'Bearer x' }, t)
    expect(claimTarget(late, null, t + TARGET_TTL_MS + 1)).toBe('missing')
  })
  it('an unused URL target forgets its bearer once the URL expires, not an hour later', () => {
    const t = 4_000_000
    const url = issueUpload({ principal: 'tok-a', stackId: 's', path: 'a/e.jar', area: 'volumes', size: 5, args: '', bearer: 'Bearer x' }, t)
    const ext = issue(t)
    issueUpload({ principal: 'tok-a', stackId: 's', path: 'a/f.jar', area: 'volumes', size: 5, args: '' }, t + TARGET_TTL_MS + 1)
    expect(isPending(url)).toBe(false)
    expect(isPending(ext)).toBe(true) // the extension's requestState still needs it
  })
  it('names the chunk temp file next to the target', () => {
    expect(chunkTemp('a/b.zip', 'u1')).toBe('a/.b.zip.chronos-upload-u1')
    expect(chunkTemp('b.zip', 'u1')).toBe('.b.zip.chronos-upload-u1')
  })
})
