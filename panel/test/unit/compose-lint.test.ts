import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bindSources, isInside, lintNormalizedCompose, lintRawCompose } from '../../server/utils/compose-lint'

const root = path.resolve('/srv/chronos/data/stacks/demo')
const protectedNets = ['chronos_default', 'chronos_docker-proxy']
const svc = (extra: Record<string, unknown>) => ({ services: { app: { image: 'nginx', ...extra } } })
const lint = (cfg: unknown) => lintNormalizedCompose(cfg, root, protectedNets).map(i => i.path)

describe('lintRawCompose', () => {
  it.each([
    ['ok', 'services:\n  app:\n    image: nginx\n', []],
    ['env_file', 'services:\n  app:\n    image: nginx\n    env_file: /proc/1/environ\n', ['services.app.env_file']],
    ['build', 'services:\n  app:\n    build: .\n', ['services.app.build']],
    ['include', 'include:\n  - /etc/x.yml\nservices:\n  app:\n    image: nginx\n', ['include']],
    ['extends file', 'services:\n  app:\n    extends:\n      file: /etc/x.yml\n      service: a\n', ['services.app.extends.file']],
    ['no services', 'volumes: {}\n', ['services']],
    ['bad yaml', 'services: [\n', ['']]
  ])('%s', (_name, text, want) => {
    expect(lintRawCompose(text).issues.map(i => i.path)).toEqual(want)
  })

  it('caps alias expansion (billion laughs)', () => {
    const bomb = 'a: &a ["x","x"]\n' + Array.from({ length: 30 }, (_, i) => `${String.fromCharCode(98 + (i % 20))}${i}: &${'l' + i} [*${i ? 'l' + (i - 1) : 'a'},*${i ? 'l' + (i - 1) : 'a'}]`).join('\n')
    expect(lintRawCompose(bomb).issues[0]!.message).toMatch(/invalid YAML.*alias/i)
  })
})

describe('lintNormalizedCompose', () => {
  const bind = (source: string) => ({ volumes: [{ type: 'bind', source, target: '/data' }] })

  it.each([
    ['plain service', svc({}), []],
    ['bind inside stack dir', svc(bind(path.join(root, 'volumes', 'app'))), []],
    ['named volume', svc({ volumes: [{ type: 'volume', source: 'data', target: '/data' }] }), []],
    ['allowed cap', svc({ cap_add: ['NET_BIND_SERVICE', 'CAP_CHOWN'] }), []],
    ['privileged', svc({ privileged: true }), ['services.app.privileged']],
    ['host network', svc({ network_mode: 'host' }), ['services.app.network_mode']],
    ['container network', svc({ network_mode: 'container:chronos-chronos-1' }), ['services.app.network_mode']],
    ['host pid', svc({ pid: 'host' }), ['services.app.pid']],
    ['host ipc', svc({ ipc: 'host' }), ['services.app.ipc']],
    ['host userns', svc({ userns_mode: 'host' }), ['services.app.userns_mode']],
    ['devices', svc({ devices: [{ source: '/dev/sda', target: '/dev/sda' }] }), ['services.app.devices']],
    ['SYS_ADMIN', svc({ cap_add: ['SYS_ADMIN'] }), ['services.app.cap_add']],
    ['seccomp unconfined', svc({ security_opt: ['seccomp=unconfined'] }), ['services.app.security_opt']],
    ['container_name', svc({ container_name: 'x' }), ['services.app.container_name']],
    ['bind /etc', svc(bind(path.resolve('/etc'))), ['services.app.volumes[0]']],
    ['bind sibling stack', svc(bind(path.resolve(root, '..', 'other'))), ['services.app.volumes[0]']],
    ['bind prefix trick', svc(bind(root + '-evil')), ['services.app.volumes[0]']],
    ['docker socket', svc(bind('/var/run/docker.sock')), ['services.app.volumes[0]']],
    ['volumes_from container', svc({ volumes_from: ['container:chronos-chronos-1'] }), ['services.app.volumes_from']],
    ['protected network', { ...svc({}), networks: { p: { name: 'chronos_docker-proxy', external: true } } }, ['networks.p']],
    ['other external network', { ...svc({}), networks: { p: { name: 'traefik', external: true } } }, []],
    ['volume driver_opts bind', { ...svc({}), volumes: { v: { driver_opts: { type: 'none', o: 'bind', device: '/etc' } } } }, ['volumes.v.driver_opts']],
    ['config file outside', { ...svc({}), configs: { c: { file: path.resolve('/etc/passwd') } } }, ['configs.c.file']],
    ['secret file inside', { ...svc({}), secrets: { s: { file: path.join(root, 'secret.txt') } } }, []]
  ])('%s', (_name, cfg, want) => {
    expect(lint(cfg)).toEqual(want)
  })
})

describe('isInside', () => {
  it.each([
    [root, true],
    [path.join(root, 'a', 'b'), true],
    [path.join(root, '..', 'demo', 'x'), true],
    [path.join(root, '..', 'demo2'), false],
    [path.resolve('/'), false]
  ])('%s -> %s', (p, want) => expect(isInside(root, p)).toBe(want))
})

describe('bindSources', () => {
  it('lists only bind sources', () => {
    expect(bindSources({ services: {
      a: { volumes: [{ type: 'bind', source: '/x/a', target: '/a' }, { type: 'volume', source: 'v', target: '/v' }] },
      b: { image: 'nginx' }
    } })).toEqual(['/x/a'])
  })
})
