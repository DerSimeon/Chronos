import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

/** PLAN §2 Security, checked against the real deploy file and handler sources. */

interface Service { volumes?: string[], environment?: Record<string, string>, command?: string[], read_only?: boolean, cap_drop?: string[], security_opt?: string[], networks?: string[], ports?: string[] }
const deploy = parse(readFileSync(path.resolve(__dirname, '../../../deploy/docker-compose.yml'), 'utf8')) as { services: Record<string, Service>, networks: Record<string, { internal?: boolean }> }
const mountsSocket = (s: Service) => (s.volumes ?? []).some(v => v.includes('docker.sock'))

describe('§2.1 socket containment (deploy/docker-compose.yml)', () => {
  it('only socket-proxy mounts the Docker socket, read-only', () => {
    const withSocket = Object.entries(deploy.services).filter(([, s]) => mountsSocket(s)).map(([n]) => n)
    expect(withSocket).toEqual(['socket-proxy'])
    expect(deploy.services['socket-proxy']!.volumes!.find(v => v.includes('docker.sock'))).toMatch(/:ro$/)
  })
  it('panel reaches Docker only through the proxy', () => {
    expect(deploy.services.chronos!.environment!.DOCKER_HOST).toBe('tcp://socket-proxy:2375')
  })
  it('proxy network is internal and the proxy publishes no ports', () => {
    expect(deploy.networks['docker-proxy']!.internal).toBe(true)
    expect(deploy.services['socket-proxy']!.networks).toEqual(['docker-proxy'])
    expect(deploy.services['socket-proxy']!.ports).toBeUndefined()
  })
  it('proxy runs locked down', () => {
    const p = deploy.services['socket-proxy']!
    expect(p.read_only).toBe(true)
    expect(p.cap_drop).toEqual(['ALL'])
    expect(p.security_opt).toContain('no-new-privileges')
    expect(p.environment!.SP_ALLOWBINDMOUNTFROM).toContain('CHRONOS_DATA_ROOT')
  })
  it('dev proxy (root docker-compose.yml) uses the same image and allowlist', () => {
    const dev = parse(readFileSync(path.resolve(__dirname, '../../../docker-compose.yml'), 'utf8')) as { services: Record<string, Service & { image?: string }> }
    const prod = deploy.services['socket-proxy'] as Service & { image?: string }
    expect(dev.services['socket-proxy']!.image).toBe(prod.image)
    expect(dev.services['socket-proxy']!.command).toEqual(prod.command)
  })
  it('secret files stay in RAM', () => {
    const v = (parse(readFileSync(path.resolve(__dirname, '../../../deploy/docker-compose.yml'), 'utf8')) as { volumes: Record<string, { driver_opts?: { type?: string } }> }).volumes
    expect(v.secrets!.driver_opts!.type).toBe('tmpfs')
    expect(deploy.services['socket-proxy']!.environment!.SP_ALLOWBINDMOUNTFROM).toContain('chronos_secrets')
  })
})

describe('§2.2 proxy allowlist', () => {
  // socket-proxy anchors each -allow<METHOD> regex to the whole path.
  const rules = Object.fromEntries((deploy.services['socket-proxy']!.command ?? [])
    .map(c => /^-allow([A-Z]+)=(.*)$/.exec(c))
    .filter(m => m !== null)
    .map(m => [m[1]!, new RegExp(`^${m[2]}$`)]))
  const allowed = (method: string, p: string) => !!rules[method]?.test(p)

  it.each([
    ['GET', '/v1.47/_ping'],
    ['GET', '/v1.47/version'],
    ['GET', '/v1.47/containers/json'],
    ['POST', '/v1.47/containers/create'],
    ['POST', '/v1.47/containers/abc/attach'],
    ['POST', '/v1.47/exec/abc/start'],
    ['POST', '/v1.47/images/create'],
    ['DELETE', '/v1.47/containers/abc'],
    ['GET', '/v1.47/events']
  ])('allows %s %s', (m, p) => expect(allowed(m, p)).toBe(true))

  it.each([
    ['GET', '/v1.47/swarm'],
    ['GET', '/v1.47/nodes'],
    ['GET', '/v1.47/services'],
    ['GET', '/v1.47/secrets'],
    ['GET', '/v1.47/configs'],
    ['GET', '/v1.47/plugins'],
    ['POST', '/v1.47/build'],
    ['POST', '/v1.47/session'],
    ['GET', '/v1.47/system/df'],
    ['POST', '/v1.47/auth'],
    ['POST', '/v1.47/commit'],
    ['POST', '/v1.47/images/load'],
    ['POST', '/v1.47/swarm/init'],
    ['PUT', '/v1.47/containers/abc/archive'],
    ['POST', '/v1.47/plugins/pull']
  ])('denies %s %s', (m, p) => expect(allowed(m, p)).toBe(false))
})

describe('§2.6 every endpoint checks access, every mutation audits', () => {
  const root = path.resolve(__dirname, '../../server')
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
  const handlers = [...files(path.join(root, 'api')), ...files(path.join(root, 'routes'))].map(f => ({ rel: path.relative(root, f).replace(/\\/g, '/'), src: readFileSync(f, 'utf8') }))
  // Public by design: they establish or end a session (and audit it).
  const PUBLIC = new Set(['api/v1/auth/login.post.ts', 'api/v1/auth/logout.post.ts', 'api/v1/auth/methods.get.ts', 'api/v1/auth/recover.post.ts', 'api/v1/auth/invite.get.ts', 'api/v1/auth/invite.post.ts', 'routes/auth/discord.get.ts',
    // OAuth for MCP clients: discovery documents, stateless registration, the token endpoint (code + PKCE or refresh token).
    'routes/.well-known/oauth-protected-resource.get.ts', 'routes/.well-known/oauth-protected-resource/mcp.get.ts', 'routes/.well-known/oauth-authorization-server.get.ts',
    'routes/oauth/register.post.ts', 'routes/oauth/token.post.ts',
    // Bearer only; every tool calls a REST handler in-process, which does its own access check and audit.
    'routes/mcp.ts',
    // Pre-signed upload URL: the single-use id is the credential; files/chunk checks the issuing token's access.
    'routes/uploads/[id].put.ts'])
  // Writes nothing (the client id is the signed registration), so nothing to audit.
  const NO_AUDIT = new Set(['routes/oauth/register.post.ts'])
  const GUARD = /requireScope|requirePrincipal|requireSessionUser|loadStack|loadSchedule/

  it('found the handlers', () => expect(handlers.length).toBeGreaterThan(40))
  it.each(handlers.map(h => [h.rel, h.src]))('%s', (rel, src) => {
    if (!PUBLIC.has(rel)) expect(src, 'no access check').toMatch(GUARD)
    if (/\.(post|put|patch|delete)\.ts$/.test(rel) && !NO_AUDIT.has(rel)) expect(src, 'mutation without audit').toMatch(/audit\(|startSession\(/)
  })
  it('mcp answers 401 without a bearer token', () => {
    expect(handlers.find(h => h.rel === 'routes/mcp.ts')!.src).toMatch(/p\?\.type !== 'token'/)
  })
  it('login paths are rate limited', () => {
    for (const f of ['api/v1/auth/login.post.ts', 'api/v1/auth/recover.post.ts', 'api/v1/auth/invite.get.ts', 'api/v1/auth/invite.post.ts']) expect(handlers.find(h => h.rel === f)!.src).toContain('assertLoginAllowed(')
  })
})
