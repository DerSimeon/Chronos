import { describe, expect, it } from 'vitest'
import { cleanLogLine, toLogLine } from '../../app/utils/stacks'

describe('cleanLogLine', () => {
  it.each([
    ['plain', '2026-12-03T13:23:33.1Z hello', '2026-12-03T13:23:33.1Z hello'],
    ['ansi', '\x1b[32mgreen\x1b[0m', 'green'],
    ['prompt overwritten by log line', '2026-12-03T13:23:33.1Z >....\r\x1b[K[13:23 INFO]: Done\r', '2026-12-03T13:23:33.1Z [13:23 INFO]: Done'],
    ['no timestamp', 'a\rb', 'b'],
    ['prompt redraw dropped', '2026-12-03T13:41:07.0Z >....', null],
    ['prompt with cursor moves dropped', '2026-12-03T13:41:54.2Z >....\x08=>....', null],
    ['bare prompt dropped', '>', null],
    ['line starting with > kept', '> say hi', '> say hi'],
    ['stray control chars removed', 'a\x07b', 'ab'],
    ['JLine mode queries (DECRQM) removed', '2026-12-07T06:47:15.6Z \x1b[?2026$p\x1b[?2027$p\x1b[?2048$p[06:47:15 INFO]: Booting up', '2026-12-07T06:47:15.6Z [06:47:15 INFO]: Booting up'],
    ['private and intermediate CSI removed', '\x1b[>4;2m\x1b[ qa\x1b[?25lb', 'ab'],
    ['OSC ended by ST removed', '\x1b]0;title\x1b\\x', 'x'],
    ['two-byte escapes removed', '\x1b=\x1b(Bx', 'x'],
    ['CR delivered as LF by SSE', '2026-12-03T14:03:40.5Z >....\n\x1b[K[14:03:40 INFO]: Done', '2026-12-03T14:03:40.5Z [14:03:40 INFO]: Done']
  ])('%s', (_n, input, out) => expect(cleanLogLine(input)).toBe(out))
})

describe('toLogLine', () => {
  it.each([
    ['game prefix', '2026-12-03T14:03:40.5Z [14:03:39 INFO]: Done', { time: '14:03:39', level: 'INFO', text: 'Done', tone: null }],
    ['warn level', '[14:03:39 WARN]: Cannot keep up!', { time: '14:03:39', level: 'WARN', text: 'Cannot keep up!', tone: 'warn' }],
    ['error in text', '2026-12-03T14:03:40.5Z java.lang.NullPointerException', { time: '14:03:40', level: '', text: 'java.lang.NullPointerException', tone: 'error' }],
    ['plain', 'hello', { time: '', level: '', text: 'hello', tone: null }]
  ])('%s', (_n, input, out) => expect(toLogLine(input)).toEqual(out))
})
