import { describe, expect, it } from 'vitest'
import { pushTick, usageTick, type UsageHistory } from '../../server/utils/stack-usage'

const sample = (project: string, id: string, cpuTotal: number, systemTotal: number, memoryBytes = 100, cpus = 4) =>
  ({ project, id, cpuTotal, systemTotal, cpus, memoryBytes })

describe('usageTick', () => {
  it('first sight is 0 % CPU, then the counter delta like docker stats', () => {
    const a = usageTick(new Map(), [sample('chr-a', 'c1', 1000, 10_000)])
    expect(a.perProject.get('chr-a')).toEqual({ cpu: 0, mem: 100 })
    // 500 of 10_000 system ticks on 4 cpus = 20 %
    const b = usageTick(a.next, [sample('chr-a', 'c1', 1500, 20_000)])
    expect(b.perProject.get('chr-a')!.cpu).toBeCloseTo(20)
  })

  it('sums containers of one project and keeps projects apart', () => {
    const prev = usageTick(new Map(), [sample('chr-a', 'c1', 0, 0), sample('chr-a', 'c2', 0, 0), sample('chr-b', 'c3', 0, 0)]).next
    const r = usageTick(prev, [sample('chr-a', 'c1', 100, 1000, 10), sample('chr-a', 'c2', 200, 1000, 20), sample('chr-b', 'c3', 0, 1000, 5)])
    expect(r.perProject.get('chr-a')).toEqual({ cpu: 120, mem: 30 })
    expect(r.perProject.get('chr-b')).toEqual({ cpu: 0, mem: 5 })
  })

  it('a recreated container (counter reset) does not go negative', () => {
    const prev = usageTick(new Map(), [sample('chr-a', 'c1', 5000, 5000)]).next
    expect(usageTick(prev, [sample('chr-a', 'c1', 10, 6000)]).perProject.get('chr-a')!.cpu).toBe(0)
  })
})

describe('pushTick', () => {
  it('caps the window, zero-fills stopped stacks and forgets them after a full idle window', () => {
    const h = new Map<string, UsageHistory>()
    for (let i = 0; i < 5; i++) pushTick(h, new Map([['chr-a', { cpu: i, mem: 1 }]]), 3)
    expect(h.get('chr-a')).toEqual({ cpu: [2, 3, 4], mem: [1, 1, 1] })
    pushTick(h, new Map(), 3)
    expect(h.get('chr-a')).toEqual({ cpu: [3, 4, 0], mem: [1, 1, 0] })
    pushTick(h, new Map(), 3)
    pushTick(h, new Map(), 3)
    expect(h.has('chr-a')).toBe(false)
  })
})
