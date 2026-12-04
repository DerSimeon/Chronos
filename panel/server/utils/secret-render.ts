import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { stringify } from 'yaml'

/** Pure parts of secret files (no Nitro imports, so unit tests load this directly). */

/** ${secret:<stack slug>/<VAR>}: a secret variable of that stack, shared with the stack whose file this is. */
const SECRET_REF = /\$\{secret:([a-z0-9-]{1,40})\/([A-Za-z_][A-Za-z0-9_]{0,127})\}/g

export interface SecretRef { slug: string, key: string }
export const refId = (r: SecretRef) => `${r.slug}/${r.key}`

/** Distinct references in a file. */
export function secretRefs(text: string): SecretRef[] {
  const seen = new Map<string, SecretRef>()
  for (const m of text.matchAll(SECRET_REF)) seen.set(`${m[1]}/${m[2]}`, { slug: m[1]!, key: m[2]! })
  return [...seen.values()]
}

/** Replaces every reference; `values` is keyed by refId. A missing value throws (never leave a half-filled file). */
export function fillSecrets(text: string, values: ReadonlyMap<string, string>): string {
  return text.replace(SECRET_REF, (ref, slug: string, key: string) => {
    const v = values.get(`${slug}/${key}`)
    if (v === undefined) throw new Error(`No value for ${ref}`)
    return v // replacer function: `$&` etc. in the value stay literal
  })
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

export interface SecretMount { service: string, target: string, source: string, writable: boolean }

/** chronos.secrets.yml: one bind per rendered file and service. */
export function secretOverride(mounts: SecretMount[]): string {
  const services: Record<string, { volumes: unknown[] }> = {}
  for (const m of mounts) {
    (services[m.service] ??= { volumes: [] }).volumes.push({ type: 'bind', source: m.source, target: m.target, read_only: !m.writable })
  }
  return `# Written by Chronos: secret files rendered in RAM. Do not edit.\n${stringify({ services })}`
}
