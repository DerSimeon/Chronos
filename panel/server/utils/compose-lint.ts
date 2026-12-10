import path from 'node:path'
import { parse } from 'yaml'

export interface LintIssue {
  path: string
  message: string
}

/** Capabilities a stack may add without `unsafe`. Everything else (SYS_ADMIN, NET_ADMIN, ...) is refused. */
const CAP_ALLOW = new Set(['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'KILL', 'NET_BIND_SERVICE', 'SETGID', 'SETUID', 'SETPCAP'])
const HOST_NAMESPACES = ['network_mode', 'pid', 'ipc', 'uts', 'cgroup', 'userns_mode'] as const

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const entries = (v: unknown) => (isObj(v) ? Object.entries(v) : [])

/** Is `p` equal to or below `root`? Uses the host's path rules (case-insensitive on Windows). */
export function isInside(root: string, p: string) {
  const norm = (s: string) => (process.platform === 'win32' ? path.resolve(s).toLowerCase() : path.resolve(s))
  const rel = path.relative(norm(root), norm(p))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** Would mounting `source` give a container the stack's `staged/` folder (staged/ itself, anything in it, or any ancestor such as the stack root)? */
export function exposesStaged(stackRoot: string, source: string) {
  const staged = path.join(path.resolve(stackRoot), 'staged')
  return isInside(source, staged) || isInside(staged, source)
}

/**
 * Checks on the YAML as written, BEFORE `docker compose config` runs: that command itself would read
 * env_file / include / extends files from the panel's filesystem (e.g. /proc/1/environ).
 */
export function lintRawCompose(text: string): { issues: LintIssue[], doc?: Obj } {
  if (text.length > 256 * 1024) return { issues: [{ path: '', message: 'compose file is larger than 256 KB' }] }
  let doc: unknown
  try {
    doc = parse(text, { maxAliasCount: 100 })
  } catch (e) {
    return { issues: [{ path: '', message: `invalid YAML: ${(e as Error).message}` }] }
  }
  if (!isObj(doc) || !isObj(doc.services) || Object.keys(doc.services).length === 0) {
    return { issues: [{ path: 'services', message: 'compose file must define at least one service' }] }
  }
  const issues: LintIssue[] = []
  if ('include' in doc) issues.push({ path: 'include', message: 'include is not allowed' })
  for (const [name, svc] of entries(doc.services)) {
    if (!isObj(svc)) continue
    const at = `services.${name}`
    if ('env_file' in svc) issues.push({ path: `${at}.env_file`, message: 'env_file is not allowed; use stack variables' })
    if ('build' in svc) issues.push({ path: `${at}.build`, message: 'build is not allowed; use a published image' })
    if (isObj(svc.extends) && 'file' in svc.extends) issues.push({ path: `${at}.extends.file`, message: 'extends from another file is not allowed' })
  }
  // Compose copies these into the container (PUT /containers/<id>/archive), which the socket proxy blocks: up fails with
  // "Method Not Allowed". `file` sources are bind mounts and work.
  for (const kind of ['configs', 'secrets'] as const) {
    for (const [name, item] of entries(doc[kind])) {
      for (const key of ['content', 'environment']) {
        if (isObj(item) && key in item) issues.push({ path: `${kind}.${name}.${key}`, message: `${kind} from ${key} are not supported; use a file in the stack directory or environment variables` })
      }
    }
  }
  return { issues, doc }
}

/**
 * Checks on the normalized model from `docker compose config --format json`
 * (variables interpolated, short syntax expanded, relative paths made absolute).
 */
/** Bind-mount source paths of all services in a normalized compose model. */
export function bindSources(config: unknown): string[] {
  if (!isObj(config)) return []
  return entries(config.services).flatMap(([, svc]) =>
    isObj(svc) && Array.isArray(svc.volumes)
      ? svc.volumes.filter(v => isObj(v) && v.type === 'bind' && typeof v.source === 'string').map(v => String((v as Obj).source))
      : [])
}

/** Most host ports one `published` range may claim. */
export const PUBLISHED_RANGE_MAX = 1000

/**
 * Host ports a normalized compose model publishes (`published` may be "8080" or a range "8000-8010").
 * Unpublished (Docker picks one) ports are skipped. Throws on a range wider than PUBLISHED_RANGE_MAX.
 */
export function publishedPorts(config: unknown): { service: string, port: number, protocol: 'tcp' | 'udp' }[] {
  if (!isObj(config)) return []
  const out = new Map<string, { service: string, port: number, protocol: 'tcp' | 'udp' }>()
  for (const [service, svc] of entries(config.services)) {
    if (!isObj(svc) || !Array.isArray(svc.ports)) continue
    for (const p of svc.ports) {
      if (!isObj(p) || p.published === undefined || p.published === '') continue
      const protocol = p.protocol === 'udp' ? 'udp' : 'tcp'
      const m = /^(\d+)(?:-(\d+))?$/.exec(String(p.published))
      if (!m) continue
      const lo = Number(m[1])
      const hi = Number(m[2] ?? m[1])
      if (hi - lo + 1 > PUBLISHED_RANGE_MAX) throw new Error(`services.${service}.ports: range ${lo}-${hi} is wider than ${PUBLISHED_RANGE_MAX} ports`)
      for (let port = lo; port <= hi; port++) out.set(`${port}/${protocol}`, { service, port, protocol })
    }
  }
  return [...out.values()]
}

/** `slug`: the stack's own networks are named chr-<slug>_*; any other chr-* network belongs to another stack or is a shared network. */
export function lintNormalizedCompose(config: unknown, stackRoot: string, protectedNetworks: readonly string[], slug: string): LintIssue[] {
  const issues: LintIssue[] = []
  const add = (p: string, message: string) => issues.push({ path: p, message })
  if (!isObj(config)) return [{ path: '', message: 'unexpected compose config output' }]

  for (const [name, svc] of entries(config.services)) {
    if (!isObj(svc)) continue
    const at = `services.${name}`

    if (svc.privileged === true) add(`${at}.privileged`, 'privileged containers are not allowed')
    if ('container_name' in svc) add(`${at}.container_name`, 'container_name is not allowed (breaks project namespacing)')
    if ('build' in svc) add(`${at}.build`, 'build is not allowed; use a published image')

    for (const key of HOST_NAMESPACES) {
      const v = svc[key]
      if (typeof v === 'string' && (v === 'host' || v.startsWith('container:'))) add(`${at}.${key}`, `${key}: ${v} is not allowed`)
    }
    if (Array.isArray(svc.devices) && svc.devices.length) add(`${at}.devices`, 'device access is not allowed')
    for (const cap of Array.isArray(svc.cap_add) ? svc.cap_add : []) {
      const c = String(cap).toUpperCase().replace(/^CAP_/, '')
      if (!CAP_ALLOW.has(c)) add(`${at}.cap_add`, `capability ${c} is not allowed`)
    }
    for (const opt of Array.isArray(svc.security_opt) ? svc.security_opt : []) {
      if (/unconfined/i.test(String(opt))) add(`${at}.security_opt`, `security_opt ${String(opt)} is not allowed`)
    }
    for (const v of Array.isArray(svc.volumes_from) ? svc.volumes_from : []) {
      if (String(v).startsWith('container:')) add(`${at}.volumes_from`, 'volumes_from another container is not allowed')
    }
    for (const [i, vol] of (Array.isArray(svc.volumes) ? svc.volumes : []).entries()) {
      if (!isObj(vol) || vol.type !== 'bind') continue
      const src = String(vol.source ?? '')
      if (/docker\.sock$/.test(src)) add(`${at}.volumes[${i}]`, 'mounting the Docker socket is not allowed')
      else if (!isInside(stackRoot, src)) add(`${at}.volumes[${i}]`, `bind mount ${src} is outside the stack directory; use ./relative paths`)
      else if (exposesStaged(stackRoot, src)) add(`${at}.volumes[${i}]`, `bind mount ${src} would expose the stack's staged files`)
    }
  }

  for (const [name, net] of entries(config.networks)) {
    const real = String((isObj(net) && net.name) || name)
    if (isObj(net) && net.external && protectedNetworks.includes(real)) {
      add(`networks.${name}`, `joining the panel's network ${real} is not allowed`)
    } else if (real.startsWith('chr-') && !real.startsWith(`chr-${slug}_`)) {
      add(`networks.${name}`, `network ${real} belongs to another stack or is a shared network; attach shared networks on the stack's Networks panel`)
    }
  }
  for (const [name, vol] of entries(config.volumes)) {
    if (isObj(vol) && isObj(vol.driver_opts) && Object.keys(vol.driver_opts).length) {
      add(`volumes.${name}.driver_opts`, 'volume driver_opts are not allowed (can bind host paths)')
    }
  }
  for (const kind of ['configs', 'secrets'] as const) {
    for (const [name, item] of entries(config[kind])) {
      if (!isObj(item) || typeof item.file !== 'string') continue
      if (!isInside(stackRoot, item.file)) add(`${kind}.${name}.file`, `${kind} file ${item.file} is outside the stack directory`)
      else if (exposesStaged(stackRoot, item.file)) add(`${kind}.${name}.file`, `${kind} file ${item.file} would expose the stack's staged files`)
    }
  }
  return issues
}
