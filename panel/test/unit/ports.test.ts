import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('createError', (o: { statusCode: number, data: { code: string } }) => Object.assign(new Error(o.data.code), o))
const { pickPorts } = await import('../../server/utils/ports')

const req = (key: string, requested: number | undefined, explicit = false, protocol: 'tcp' | 'udp' = 'tcp') => ({ key, requested, explicit, protocol })

describe('pickPorts', () => {
  it.each([
    ['default free', [req('A', 25565)], [], [25565]],
    ['default taken falls back to range', [req('A', 25565)], ['25565/tcp'], [25566]],
    ['two requests get distinct ports', [req('A', 25565), req('B', 25565)], [], [25565, 25566]],
    ['explicit free', [req('A', 30000, true)], [], [30000]],
    ['udp and tcp are separate', [req('A', 25565, false, 'udp')], ['25565/tcp'], [25565]],
    ['no default uses range', [req('A', undefined)], ['25565/tcp'], [25566]]
  ])('%s', (_n, requests, taken, ports) => {
    expect(pickPorts(requests, new Set(taken), [25565, 25570]).map(p => p.port)).toEqual(ports)
  })

  it.each([
    ['explicit taken', [req('A', 25565, true)], ['25565/tcp'], 'port_taken'],
    ['range exhausted', [req('A', 1)], ['1/tcp', '25565/tcp', '25566/tcp'], 'no_free_port']
  ])('%s', (_n, requests, taken, code) => {
    expect(() => pickPorts(requests, new Set(taken), [25565, 25566])).toThrow(code)
  })
})
