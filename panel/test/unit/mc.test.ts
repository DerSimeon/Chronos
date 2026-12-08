import { describe, expect, it } from 'vitest'
import { MC_STALE_MS, mcReportSchema, mcView, storeMcReport } from '../../server/utils/mc'
import { DEFAULT_ROLE_SCOPES, readScopeOf, SCOPES } from '../../shared/utils/scopes'

const server = { name: 'lobby', address: '10.0.0.2:25565', online: true, players: ['Steve'] }

describe('mc report validation', () => {
  it.each([
    ['valid', { online: 1, servers: [server] }, true],
    ['no servers', { online: 0, servers: [] }, true],
    ['negative count', { online: -1, servers: [] }, false],
    ['fractional count', { online: 1.5, servers: [] }, false],
    ['empty server name', { online: 0, servers: [{ ...server, name: ' ' }] }, false],
    ['player name too long', { online: 1, servers: [{ ...server, players: ['x'.repeat(33)] }] }, false],
    ['online not boolean', { online: 0, servers: [{ ...server, online: 'yes' }] }, false],
    ['missing players', { online: 0, servers: [{ name: 'a', address: '', online: false }] }, false]
  ])('%s', (_n, body, ok) => expect(mcReportSchema.safeParse(body).success).toBe(ok))
})

describe('mc report store', () => {
  it('audits on first report and after staleness only', () => {
    const t0 = 1_000_000_000_000
    expect(storeMcReport({ online: 1, servers: [server] }, t0)).toBe(true)
    expect(storeMcReport({ online: 1, servers: [server] }, t0 + 5000)).toBe(false)
    expect(mcView(t0 + 5000 + MC_STALE_MS)?.stale).toBe(false)
    expect(mcView(t0 + 5001 + MC_STALE_MS)?.stale).toBe(true)
    expect(storeMcReport({ online: 0, servers: [] }, t0 + 5001 + MC_STALE_MS)).toBe(true)
  })
})

describe('mc scopes', () => {
  it('exist, report builds on read, only admin reports by default', () => {
    expect(SCOPES).toContain('mc:read')
    expect(readScopeOf('mc:report')).toBe('mc:read')
    expect(DEFAULT_ROLE_SCOPES.viewer).toContain('mc:read')
    expect(DEFAULT_ROLE_SCOPES.viewer).not.toContain('mc:report')
    expect(DEFAULT_ROLE_SCOPES.operator).not.toContain('mc:report')
  })
})
