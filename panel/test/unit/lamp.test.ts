import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en.json'
import { issueSummary, lampReason, lampState, stackIssues, stackLamp, type Container } from '../../app/utils/stacks'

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

describe('why a stack needs attention', () => {
  const reasons = en.reason as Record<string, string>
  // Throws on a key missing from the locale file.
  const t = (key: string, params: Record<string, unknown> = {}) =>
    reasons[key.replace('reason.', '')]!.replace(/\{(\w+)\}/g, (_, p) => String(params[p]))

  it.each([
    [crashed, 'exited with code 1'],
    [c('exited', 'Exited (137) 2 minutes ago'), 'killed (exit code 137), possibly out of memory'],
    [c('restarting', 'Restarting (1) 2 seconds ago'), 'keeps restarting, last exit code 1'],
    [c('restarting', ''), 'keeps restarting'],
    [c('dead', 'Dead'), 'dead, Docker could not remove it'],
    [c('paused', 'Up 3 hours (Paused)'), 'paused'],
    [c('running', 'Up 1 hour (unhealthy)', 'unhealthy'), 'health check failing'],
    [c('running', 'Up 2 seconds (health: starting)', 'starting'), 'health check still starting'],
    [c('created', 'Created'), 'Created'],
    [c('created', ''), 'created']
  ])('%o: %s', (container, reason) => {
    expect(lampReason(t, container)).toBe(reason)
  })

  it('lists the worst service first and skips healthy and finished ones', () => {
    const starting = c('running', 'Up 2 seconds (health: starting)', 'starting')
    expect(stackIssues([up, starting, done, crashed]).map(i => i.container)).toEqual([crashed, starting])
    expect(issueSummary(t, [starting, crashed])).toBe('x: exited with code 1 (+1 more)')
    expect(issueSummary(t, [crashed])).toBe('x: exited with code 1')
    expect(issueSummary(t, [up, done])).toBe('')
  })
})
