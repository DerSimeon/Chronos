import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withStackLock } from '../../server/utils/jobs'

// Driver mocked; `calls` is the order of side effects: saving must be back on before the first byte goes out.
let calls: string[] = []
let failCommand: string | null = null
let pack: (signal: AbortSignal) => Promise<unknown>
const destroy = vi.fn()
const ok = async () => ({ size: 3, stream: { destroy }, skipped: 0 })
const node = {
  files: {
    list: async (_s: string, rel: string) => {
      if (rel === 'nope') throw Object.assign(new Error(), { code: 'ENOENT' })
      return []
    },
    pack: async (_s: string, _rel: string, _area: string, _max: number, signal: AbortSignal) => {
      calls.push('pack')
      return pack(signal)
    }
  },
  composeLogs: (_p: unknown, _s: string, _o: unknown, onLine: (l: string) => void) => {
    setTimeout(() => onLine('Saved the game'), 1)
    return () => {}
  },
  sendInput: async (_s: string, _svc: string, c: string) => {
    calls.push(c)
    if (c === failCommand) throw new Error('not running')
  }
}
vi.stubGlobal('createError', (o: { statusCode: number, data: { code: string } }) => Object.assign(new Error(o.data.code), o))
vi.stubGlobal('useNode', () => node)
vi.stubGlobal('composeProject', () => ({}))
vi.stubGlobal('getTemplate', async () => ({ backup: { files: { exclude: [], before: ['save-off', 'save-all flush'], after: ['save-on'], waitFor: 'Saved the game' } } }))
vi.stubGlobal('assertStaging', () => {})
vi.stubGlobal('withStackLock', withStackLock)
vi.stubGlobal('audit', async () => {
  calls.push('audit')
})
vi.stubGlobal('setResponseHeaders', () => {})
vi.stubGlobal('sendStream', async () => {
  calls.push('send')
})
vi.stubGlobal('fileOp', (await import('../../server/utils/files')).fileOp)
const backups = await import('../../server/utils/backups')
vi.stubGlobal('backupSpec', backups.backupSpec)
vi.stubGlobal('consoleHooks', backups.consoleHooks)
const { folderFilename, PACK_MS, sendFolder } = await import('../../server/utils/folder-download')

const stack = { id: 'id', slug: 's', nodeId: 'local', templateSlug: 'paper', primaryService: 'server', staging: true } as never
let res: EventEmitter
const send = (path = 'world', area: 'volumes' | 'staged' = 'volumes') => sendFolder({ node: { res } } as never, stack, { path, area })

beforeEach(() => {
  calls = []
  failCommand = null
  pack = ok
  destroy.mockClear()
  res = new EventEmitter()
})

describe('sendFolder', () => {
  const PAUSED = ['save-off', 'save-all flush', 'pack', 'save-on']

  it('saving is back on before anything is sent; the stream is freed when the response closes', async () => {
    await send()
    expect(calls).toEqual([...PAUSED, 'audit', 'send'])
    res.emit('close')
    expect(destroy).toHaveBeenCalled()
  })

  it('saving is back on after a failed pack, and the lock is free again', async () => {
    pack = async () => {
      throw Object.assign(new Error(), { code: 'EACCES' })
    }
    await expect(send()).rejects.toMatchObject({ statusCode: 403 })
    expect(calls).toEqual(PAUSED)
    pack = ok
    await send()
  })

  it('a client that leaves ends the packing; saving is back on', async () => {
    pack = signal => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
      res.emit('close')
    })
    await expect(send()).rejects.toMatchObject({ statusCode: 499 })
    expect(calls).toEqual(PAUSED)
  })

  it('a client that leaves just as the archive is done frees it', async () => {
    pack = async () => {
      res.emit('close')
      return ok()
    }
    await expect(send()).rejects.toMatchObject({ statusCode: 499 })
    expect(destroy).toHaveBeenCalled()
    expect(calls).toEqual(PAUSED)
  })

  it('gives up after PACK_MS', async () => {
    vi.useFakeTimers()
    pack = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    const p = expect(send()).rejects.toMatchObject({ statusCode: 413, data: { code: 'too_slow' } })
    await vi.advanceTimersByTimeAsync(PACK_MS + 1)
    await p
    vi.useRealTimers()
    expect(calls).toEqual(PAUSED)
    expect(PACK_MS).toBeLessThan(100_000)
  })

  it('says so when saving could not be turned back on', async () => {
    failCommand = 'save-on'
    await expect(send()).rejects.toMatchObject({ statusCode: 409, data: { code: 'hook_failed' } })
    expect(calls).toEqual([...PAUSED, 'save-on'])
    expect(destroy).toHaveBeenCalled()
  })

  it('a stopped server is packed without hooks getting in the way', async () => {
    node.sendInput = vi.fn(node.sendInput).mockRejectedValue(new Error('not running'))
    await send()
    expect(calls).toEqual(['pack', 'audit', 'send'])
    vi.mocked(node.sendInput).mockReset().mockImplementation(async (_s, _svc, c) => {
      calls.push(c)
    })
  })

  it('a bad path and staged files never touch the server', async () => {
    await expect(send('nope')).rejects.toMatchObject({ statusCode: 404 })
    expect(calls).toEqual([])
    await send('world', 'staged')
    expect(calls).toEqual(['pack', 'audit', 'send'])
  })

  it('is refused while another job has the stack', async () => {
    await withStackLock('id', async () => {
      await expect(send()).rejects.toMatchObject({ statusCode: 409, data: { code: 'busy' } })
    })
    expect(calls).toEqual([])
  })
})

it.each([
  ['data/world', 'world.tar.gz'],
  ['', 's.tar.gz'],
  ['.', 's.tar.gz'],
  ['a/x\'; rm -rf ~; \'', 'x_rm_-rf_.tar.gz']
])('folderFilename(%j) is safe in a shell line', (path, name) => expect(folderFilename('s', path)).toBe(name))
