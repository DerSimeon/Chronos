import { describe, expect, it } from 'vitest'
import { timeAgo } from '../../app/utils/errors'

describe('timeAgo follows the UI language', () => {
  const ago = (s: number) => new Date(Date.now() - s * 1000)
  it.each([
    ['en', 5, 'now'],
    ['en', 3 * 3600 + 5, '3h ago'],
    ['en', -(5 * 60 + 5), 'in 5m'],
    ['de', 5, 'jetzt'],
    ['de', 3 * 3600 + 5, 'vor 3 Std.'],
    ['de', 2 * 86400 + 5, 'vorgestern'],
    ['en', null, '—']
  ])('%s %s s -> %s', (locale, s, want) => expect(timeAgo(s === null ? null : ago(s), locale)).toBe(want))
})
