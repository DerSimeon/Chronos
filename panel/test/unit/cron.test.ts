import { describe, expect, it } from 'vitest'
import { cronProblem, nextRuns } from '../../shared/utils/cron'

describe('cronProblem', () => {
  it.each([
    ['* * * * *', 'UTC', null],
    ['0 4 * * 1-5', 'Europe/Berlin', null],
    ['*/5 * * * * *', 'UTC', 'Use 5 fields: minute hour day month weekday'],
    ['* * *', 'UTC', 'Use 5 fields: minute hour day month weekday'],
    ['61 * * * *', 'UTC', 'Invalid value for minute: 61'],
    ['* * * * *', 'Nope/Nowhere', 'Unknown timezone Nope/Nowhere']
  ])('%s %s', (cron, tz, out) => expect(cronProblem(cron, tz)).toBe(out))
})

describe('nextRuns (fixed clock)', () => {
  const iso = (d: Date[]) => d.map(x => x.toISOString())
  it('every minute, strictly after the clock', () => {
    expect(iso(nextRuns('* * * * *', 'UTC', 3, new Date('2026-12-03T10:00:00Z'))))
      .toEqual(['2026-12-03T10:01:00.000Z', '2026-12-03T10:02:00.000Z', '2026-12-03T10:03:00.000Z'])
  })
  it('04:00 Berlin is 03:00 UTC in winter and 02:00 UTC in summer', () => {
    expect(iso(nextRuns('0 4 * * *', 'Europe/Berlin', 1, new Date('2026-12-03T12:00:00Z')))).toEqual(['2026-12-04T03:00:00.000Z'])
    expect(iso(nextRuns('0 4 * * *', 'Europe/Berlin', 1, new Date('2026-07-01T12:00:00Z')))).toEqual(['2026-07-02T02:00:00.000Z'])
  })
  it('02:30 Berlin on the spring-forward night still fires once', () => {
    const runs = nextRuns('30 2 * * *', 'Europe/Berlin', 2, new Date('2026-03-28T12:00:00Z'))
    expect(runs).toHaveLength(2)
    expect(new Set(iso(runs)).size).toBe(2)
  })
  it('invalid gives no runs', () => expect(nextRuns('nope', 'UTC')).toEqual([]))
})
