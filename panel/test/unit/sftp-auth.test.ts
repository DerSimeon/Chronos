import { describe, expect, it } from 'vitest'
import { createLoginLimiter, memoryStore } from '../../server/utils/login-limit'
import { parseSftpUsername, sftpAccess, sftpTarget, toRel } from '../../server/utils/sftp-auth'
import { DEFAULT_ROLE_SCOPES as ROLE_SCOPES, type Scope } from '../../shared/utils/scopes'

describe('parseSftpUsername', () => {
  it.each([
    ['alice.mc-1', { username: 'alice', slug: 'mc-1' }],
    ['first.last.survival', { username: 'first.last', slug: 'survival' }],
    ['alice', null],
    ['.mc', null],
    ['alice.', null],
    ['alice.MC', null],
    ['alice.mc/..', null]
  ])('%s', (login, out) => expect(parseSftpUsername(login)).toEqual(out))
})

describe('sftpAccess', () => {
  const S = 'stack-1'
  const c = (scopes: readonly Scope[], o: { disabled?: boolean, resourceIds?: string[] } = {}) =>
    ({ disabled: !!o.disabled, scopes: new Set(scopes), resourceIds: o.resourceIds ?? [] })
  it.each([
    ['no principal', null, null],
    ['admin', c(ROLE_SCOPES.admin), 'write'],
    ['operator', c(ROLE_SCOPES.operator), 'write'],
    ['viewer reads only', c(ROLE_SCOPES.viewer), 'read'],
    ['disabled user', c(ROLE_SCOPES.admin, { disabled: true }), null],
    ['token without files scope', c(['stack:read']), null],
    ['write scope alone is not enough', c(['server:files:write']), null],
    ['token for this stack', c(['server:files:read', 'server:files:write'], { resourceIds: [S] }), 'write'],
    ['token for another stack', c(['server:files:read'], { resourceIds: ['other'] }), null]
  ] as const)('%s', (_n, cand, out) => expect(sftpAccess(cand, S)).toBe(out))
})

describe('toRel', () => {
  it.each([
    ['/', ''],
    ['.', ''],
    ['/data/server.properties', 'data/server.properties'],
    ['data/../../..', ''],
    ['/../../etc/passwd', 'etc/passwd'],
    [String.raw`\..\..\x`, 'x']
  ])('%s', (p, out) => expect(toRel(p)).toBe(out))
})

describe('createLoginLimiter', () => {
  it('blocks after max failures and forgets after the window', async () => {
    let t = 0
    const l = createLoginLimiter(3, 1000, memoryStore(), () => t)
    for (let i = 0; i < 3; i++) await l.fail('ip')
    expect(await l.blocked('ip')).toBe(true)
    expect(await l.blocked('other')).toBe(false)
    t = 1001
    expect(await l.blocked('ip')).toBe(false)
  })
  it('reports Retry-After from the oldest failure and resets on success', async () => {
    let t = 0
    const l = createLoginLimiter(2, 10_000, memoryStore(), () => t)
    await l.fail('u')
    t = 4000
    await l.fail('u')
    expect(await l.retryAfter('u')).toBe(6)
    await l.reset('u')
    expect(await l.blocked('u')).toBe(false)
  })
})

describe('sftpTarget', () => {
  const v = (rel: string) => ({ area: 'volumes', rel })
  it.each([
    ['/.staged', true, 'staged-root'],
    ['/.staged/', true, 'staged-root'],
    ['/.staged/a/b', true, { area: 'staged', rel: 'a/b' }],
    ['/x/../.staged/a', true, { area: 'staged', rel: 'a' }],
    ['/.staged/../data', true, v('data')],
    ['/.staged/..', true, v('')],
    ['/.stagedx', true, v('.stagedx')],
    ['/.stagedx/a', true, v('.stagedx/a')],
    ['/data/.staged', true, v('data/.staged')],
    ['/', true, v('')],
    ['/.staged', false, v('.staged')],
    ['/.staged/a/b', false, v('.staged/a/b')]
  ] as const)('%s (staging %s)', (p, staging, want) => {
    expect(sftpTarget(p, staging)).toEqual(want)
  })
})
