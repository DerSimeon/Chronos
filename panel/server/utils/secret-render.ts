import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { stringify } from 'yaml'

/** Pure parts of secret files (no Nitro imports, so unit tests load this directly). */

/**
 * ${secret:<stack slug>/<VAR>}: a secret variable of that stack, shared with the stack whose file this is.
 * `#password` after the name takes only the password of a URL secret (a database login's URL, for apps that want it alone).
 */
const SECRET_REF = /\$\{secret:([a-z0-9-]{1,40})\/([A-Za-z_][A-Za-z0-9_]{0,127})(#password)?\}/g

export interface SecretRef { slug: string, key: string, part?: 'password' }
export const refId = (r: SecretRef) => `${r.slug}/${r.key}${r.part ? `#${r.part}` : ''}`
const toRef = (slug: string, key: string, part?: string): SecretRef => (part ? { slug, key, part: 'password' } : { slug, key })

/** Distinct references in a file. */
export function secretRefs(text: string): SecretRef[] {
  const seen = new Map<string, SecretRef>()
  for (const m of text.matchAll(SECRET_REF)) {
    const r = toRef(m[1]!, m[2]!, m[3])
    seen.set(refId(r), r)
  }
  return [...seen.values()]
}

/** Replaces every reference; `values` is keyed by refId. A missing value throws (never leave a half-filled file). */
export function fillSecrets(text: string, values: ReadonlyMap<string, string>): string {
  return text.replace(SECRET_REF, (ref, slug: string, key: string, part?: string) => {
    const v = values.get(refId(toRef(slug, key, part)))
    if (v === undefined) throw new Error(`No value for ${ref}`)
    return v // replacer function: `$&` etc. in the value stay literal
  })
}

/** The value a reference stands for, given its variable's value; null when `#password` finds no URL password. */
export function refValue(r: SecretRef, value: string): string | null {
  if (!r.part) return value
  try {
    return decodeURIComponent(new URL(value).password) || null
  } catch {
    return null
  }
}

/** Name of a rendered file in the RAM dir: stable per path, no directories. */
export const secretFileName = (rel: string) => createHash('sha256').update(rel).digest('hex').slice(0, 24)

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * Where `rel` (under the stack's volumes/) shows up in each service: via the bind with the longest source
 * that contains it. `volumesRoot` is the host path of volumes/, as compose config reports bind sources.
 */
export function containerTargets(config: unknown, volumesRoot: string, rel: string): { service: string, target: string }[] {
  const file = `${norm(volumesRoot)}/${rel}`
  const services = (config as { services?: Record<string, { volumes?: unknown[] }> } | null)?.services ?? {}
  const out: { service: string, target: string }[] = []
  for (const [service, svc] of Object.entries(services)) {
    let best: { source: string, target: string } | null = null
    for (const v of svc?.volumes ?? []) {
      const b = v as { type?: string, source?: unknown, target?: unknown }
      if (b.type !== 'bind' || typeof b.source !== 'string' || typeof b.target !== 'string') continue
      const source = norm(b.source)
      if ((file === source || file.startsWith(`${source}/`)) && (!best || source.length > best.source.length)) best = { source, target: b.target }
    }
    if (best) out.push({ service, target: posix.join(best.target, file.slice(best.source.length)) })
  }
  return out
}

/** Whether some service bind-mounts exactly `rel` (its folder root): such a folder is never replaced by a RAM copy. */
export function isBindRoot(config: unknown, volumesRoot: string, rel: string): boolean {
  const dir = norm(`${norm(volumesRoot)}/${rel}`)
  const services = (config as { services?: Record<string, { volumes?: unknown[] }> } | null)?.services ?? {}
  return Object.values(services).some(svc => (svc?.volumes ?? []).some((v) => {
    const b = v as { type?: string, source?: unknown }
    return b.type === 'bind' && typeof b.source === 'string' && norm(b.source) === dir
  }))
}

/*
 * Writable secret files: apps like Paper save their config as temp file + rename, and a rename onto a single-file
 * bind mount fails (EBUSY). So a writable file is mounted with a RAM copy of its whole folder when that is safe:
 * only plain files (a copy would hide subfolders), within the caps, and not a mount root (e.g. /data itself).
 */
export const FOLDER_COPY_MAX_FILES = 50
export const FOLDER_COPY_MAX_BYTES = 4 * 1024 * 1024

export function folderCopyable(entries: readonly { type: string, size: number }[], bindRoot: boolean): boolean {
  return !bindRoot
    && entries.length <= FOLDER_COPY_MAX_FILES
    && entries.every(e => e.type === 'file')
    && entries.reduce((n, e) => n + e.size, 0) <= FOLDER_COPY_MAX_BYTES
}

export interface SecretMount { service: string, target: string, source: string, writable: boolean }

/** Secret env (`SecretEnv`): env var name -> `<stack slug>/<VAR>`, optionally `#password`. */
export function parseSecretRef(ref: string): SecretRef | null {
  const m = /^([a-z0-9-]{1,40})\/([A-Za-z_][A-Za-z0-9_]{0,127})(#password)?$/.exec(ref)
  return m ? toRef(m[1]!, m[2]!, m[3]) : null
}

/**
 * Why `name` can't be a secret env var, or null. The value is compose's own child env, so it must not shadow a
 * stack variable (compose interpolates those from the same env) or anything compose and docker read themselves.
 */
export function secretEnvNameIssue(name: string, stackVarKeys: readonly string[], sameVar = false): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) return 'Letters, digits and _ only, not starting with a digit'
  if (/^(COMPOSE_|DOCKER_|BUILDKIT_)/i.test(name) || ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT'].includes(name.toUpperCase())) return 'Reserved name'
  // sameVar: the env is this stack's own secret var of the same name (`<slug>/<name>`), so both carry one value.
  if (stackVarKeys.includes(name) && !sameVar) return 'Already a variable of this stack'
  return null
}

/**
 * chronos.secrets.yml: one bind per rendered file and service, plus secret env names without values (compose
 * takes a bare `environment` entry from its own env, which the panel fills on Up). Docker must not create a missing
 * source: after a reboot a container would start with an empty folder (on disk, if the RAM dir is not mounted yet)
 * instead of failing, and only a failed start is repeated by the refill (server/plugins/secrets.ts).
 */
export function secretOverride(mounts: SecretMount[], env: { service: string, names: string[] } | null = null): string {
  const services: Record<string, { volumes?: unknown[], environment?: string[] }> = {}
  for (const m of mounts) {
    ((services[m.service] ??= {}).volumes ??= []).push({ type: 'bind', source: m.source, target: m.target, read_only: !m.writable, bind: { create_host_path: false } })
  }
  if (env?.names.length) (services[env.service] ??= {}).environment = [...env.names].sort()
  return `# Written by Chronos: secret files rendered in RAM, secret env names. Do not edit.\n${stringify({ services })}`
}
