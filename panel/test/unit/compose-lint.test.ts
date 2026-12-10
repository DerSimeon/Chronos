import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bindSources, exposesStaged, isInside, lintNormalizedCompose, lintRawCompose, publishedPorts } from '../../server/utils/compose-lint'

const root = path.resolve('/srv/chronos/data/stacks/demo')
const protectedNets = ['chronos_default', 'chronos_docker-proxy']
const svc = (extra: Record<string, unknown>) => ({ services: { app: { image: 'nginx', ...extra } } })
const lint = (cfg: unknown) => lintNormalizedCompose(cfg, root, protectedNets, 'demo').map(i => i.path)

describe('lintRawCompose', () => {
  it.each([
    ['ok', 'services:\n  app:\n    image: nginx\n', []],
    ['env_file', 'services:\n  app:\n    image: nginx\n    env_file: /proc/1/environ\n', ['services.app.env_file']],
    ['build', 'services:\n  app:\n    build: .\n', ['services.app.build']],
    ['include', 'include:\n  - /etc/x.yml\nservices:\n  app:\n    image: nginx\n', ['include']],
    ['extends file', 'services:\n  app:\n    extends:\n      file: /etc/x.yml\n      service: a\n', ['services.app.extends.file']],
    ['inline config', 'services:\n  app:\n    image: nginx\nconfigs:\n  c:\n    content: x\n', ['configs.c.content']],
    ['secret from env', 'services:\n  app:\n    image: nginx\nsecrets:\n  s:\n    environment: X\n', ['secrets.s.environment']],
    ['config from file', 'services:\n  app:\n    image: nginx\nconfigs:\n  c:\n    file: ./volumes/c\n', []],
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
    ['own default network', { ...svc({}), networks: { default: { name: 'chr-demo_default' } } }, []],
    ['shared network by hand', { ...svc({}), networks: { s: { name: 'chr-net-haven', external: true } } }, ['networks.s']],
    ['other stack network', { ...svc({}), networks: { s: { name: 'chr-other_default', external: true } } }, ['networks.s']],
    ['own prefix lookalike', { ...svc({}), networks: { s: { name: 'chr-demo-x_default' } } }, ['networks.s']],
    ['volume driver_opts bind', { ...svc({}), volumes: { v: { driver_opts: { type: 'none', o: 'bind', device: '/etc' } } } }, ['volumes.v.driver_opts']],
    ['config file outside', { ...svc({}), configs: { c: { file: path.resolve('/etc/passwd') } } }, ['configs.c.file']],
    ['secret file inside', { ...svc({}), secrets: { s: { file: path.join(root, 'secret.txt') } } }, []],
    ['bind stack root', svc(bind(root)), ['services.app.volumes[0]']],
    ['bind staged', svc(bind(path.join(root, 'staged'))), ['services.app.volumes[0]']],
    ['bind inside staged', svc(bind(path.join(root, 'staged', 'x'))), ['services.app.volumes[0]']],
    ['bind volumes/data', svc(bind(path.join(root, 'volumes', 'data'))), []],
    ['bind stagedx', svc(bind(path.join(root, 'stagedx'))), []],
    ['config file in staged', { ...svc({}), configs: { c: { file: path.join(root, 'staged', 'x') } } }, ['configs.c.file']]
  ])('%s', (_name, cfg, want) => {
    expect(lint(cfg)).toEqual(want)
  })
})

describe('exposesStaged', () => {
  it.each([
    [root, true],
    [path.dirname(root), true],
    [path.resolve('/'), true],
    [path.join(root, 'staged'), true],
    [path.join(root, 'staged', 'x'), true],
    [path.join(root, 'volumes', 'data'), false],
    [path.join(root, 'stagedx'), false]
  ])('%s -> %s', (p, want) => expect(exposesStaged(root, p)).toBe(want))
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

describe('publishedPorts', () => {
  const ports = (list: unknown[]) => publishedPorts({ services: { app: { ports: list } } })
  it.each([
    ['single', [{ target: 80, published: '8080', protocol: 'tcp' }], ['8080/tcp']],
    ['udp kept', [{ target: 19132, published: '19132', protocol: 'udp' }], ['19132/udp']],
    ['tcp and udp on one number are two ports', [{ target: 1, published: '25565', protocol: 'tcp' }, { target: 1, published: '25565', protocol: 'udp' }], ['25565/tcp', '25565/udp']],
    ['range expands', [{ target: 7000, published: '7000-7002', protocol: 'tcp' }], ['7000/tcp', '7001/tcp', '7002/tcp']],
    ['unpublished skipped', [{ target: 80, protocol: 'tcp' }, { target: 81, published: '', protocol: 'tcp' }], []],
    ['duplicates once', [{ target: 80, published: '8080' }, { target: 81, published: '8080' }], ['8080/tcp']],
    ['host_ip still claims the port', [{ target: 5432, published: '5432', host_ip: '127.0.0.1' }], ['5432/tcp']]
  ])('%s', (_, list, expected) => {
    expect(ports(list).map(p => `${p.port}/${p.protocol}`)).toEqual(expected)
  })
  it('names the service and refuses huge ranges', () => {
    expect(publishedPorts({ services: { a: { ports: [{ published: '1' }] }, b: { ports: [{ published: '2' }] } } }).map(p => p.service)).toEqual(['a', 'b'])
    expect(() => ports([{ published: '1000-3000' }])).toThrow(/wider than/)
  })
})
