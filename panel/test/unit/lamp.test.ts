import { describe, expect, it } from 'vitest'
import { lampState, stackLamp, type Container } from '../../app/utils/stacks'

const c = (state: string, status: string, health: string | null = null): Container =>
  ({ name: 'x', service: 'x', image: 'x', ports: [], state, status, health })
const up = c('running', 'Up 3 hours (healthy)', 'healthy')
const done = c('exited', 'Exited (0) 3 hours ago')
const crashed = c('exited', 'Exited (1) 3 hours ago')

describe('stack state', () => {
  it.each([
    [up, 'ok'],
    [done, 'off'],
    [crashed, 'fault'],
    [c('exited', 'Exited (137) 2 minutes ago'), 'fault'],
    [c('dead', 'Dead'), 'fault'],
    [c('running', 'Up 1 hour (unhealthy)', 'unhealthy'), 'fault'],
    [c('restarting', 'Restarting (0) 2 seconds ago'), 'caution']
  ])('container %o is %s', (container, lamp) => {
    expect(lampState(container)).toBe(lamp)
  })

  it('a finished one-shot service does not fault its stack', () => {
    expect(stackLamp([done, up])).toBe('ok')
    expect(stackLamp([done])).toBe('off')
    expect(stackLamp([done, up, crashed])).toBe('fault')
  })
})
