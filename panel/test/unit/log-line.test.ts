import { describe, expect, it } from 'vitest'
import { cleanLogLine } from '../../app/utils/stacks'

describe('cleanLogLine', () => {
  it.each([
    ['plain', '2026-12-03T13:23:33.1Z hello', '2026-12-03T13:23:33.1Z hello'],
    ['ansi', '\x1b[32mgreen\x1b[0m', 'green'],
    ['prompt overwritten by log line', '2026-12-03T13:23:33.1Z >....\r\x1b[K[13:23 INFO]: Done\r', '2026-12-03T13:23:33.1Z [13:23 INFO]: Done'],
    ['no timestamp', 'a\rb', 'b']
  ])('%s', (_n, input, out) => expect(cleanLogLine(input)).toBe(out))
})
