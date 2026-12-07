import { Document, Scalar, parse, type YAMLSeq } from 'yaml'
import type { Layout } from './network-rules'
import * as z from 'zod'

/** Pure rules for retention and the resource budget (no Nitro imports, so unit tests load this directly). */

export interface Retention {
  keepLast?: number
  keepDays?: number
}

/**
 * Backups to delete: beyond the newest `keepLast`, or older than `keepDays`. Pinned and unfinished
 * backups never go and don't use up a keepLast slot. No rule = keep everything.
 */
export function toPrune<B extends { id: string, createdAt: Date, pinned: boolean, status: string }>(backups: B[], r: Retention, now = new Date()): B[] {
  const candidates = backups.filter(b => !b.pinned && b.status === 'ok').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  const cutoff = r.keepDays ? now.getTime() - r.keepDays * 86_400_000 : null
  return candidates.filter((b, i) => (r.keepLast !== undefined && i >= r.keepLast) || (cutoff !== null && b.createdAt.getTime() < cutoff))
}

/** "32G", "1536M", "512m", "2g" -> MiB. null if unparseable. */
export function parseMemoryMb(s: string | undefined): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([mg])i?b?\s*$/i.exec(s ?? '')
  if (!m) return null
  return Math.round(Number(m[1]) * (m[2]!.toLowerCase() === 'g' ? 1024 : 1))
}

export interface Limits {
  cpus: number | null
  memoryMb: number | null
}
export interface Budget {
  cpus: number | null
  memoryMb: number | null
}

/** Services the stack's limits apply to: the primary service, else every service in the compose file. */
export function limitTargets(compose: string, primaryService: string | null): string[] {
  if (primaryService) return [primaryService]
  const doc = parse(compose) as { services?: Record<string, unknown> } | null
  return Object.keys(doc?.services ?? {})
}

/** What a stack reserves: its limits times the services they apply to. */
export function allocation(l: Limits, targets: number): Limits {
  return { cpus: l.cpus === null ? null : l.cpus * targets, memoryMb: l.memoryMb === null ? null : l.memoryMb * targets }
}

/**
 * Why starting a stack would break the node budget, or null. `others` are the allocations of the
 * other running stacks. With no budget set, everything goes.
 */
export function budgetProblem(budget: Budget, stack: Limits, others: Limits[]): string | null {
  const sum = (k: keyof Limits) => others.reduce((a, o) => a + (o[k] ?? 0), 0)
  for (const [k, unit, label] of [['cpus', '', 'CPU'], ['memoryMb', ' MiB', 'memory']] as const) {
    const cap = budget[k]
    if (cap === null) continue
    const own = stack[k]
    if (own === null) return `The node has a ${label} budget: set a ${label} limit for this stack first (Resources).`
    const used = sum(k)
    if (used + own > cap + 1e-9) return `Over the ${label} budget: ${fmt(used)}${unit} in use by running stacks + ${fmt(own)}${unit} > ${fmt(cap)}${unit}.`
  }
  return null
}
const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** Container settings beyond CPU/memory limits. An omitted field = Docker / compose file default. */
export const resourceOptionsSchema = z.object({
  memoryReservationMb: z.number().int().min(16).max(16 * 1024 * 1024).optional(),
  /** Swap on top of the memory limit (memswap_limit = limit + swap). 0 = no swap. */
  swapMb: z.number().int().min(0).max(16 * 1024 * 1024).optional(),
  oomKillDisable: z.boolean().optional(),
  cpuShares: z.number().int().min(2).max(262144).optional(),
  restart: z.enum(['no', 'always', 'on-failure', 'unless-stopped']).optional(),
  stopSignal: z.string().regex(/^SIG[A-Z0-9+-]{1,16}$/).optional(),
  stopGraceSeconds: z.number().int().min(0).max(3600).optional(),
  logMaxSizeMb: z.number().int().min(1).max(10240).optional(),
  logMaxFiles: z.number().int().min(1).max(100).optional(),
  /** JVM_OPTS on the primary service (itzg images). No $ (compose would interpolate it), no line breaks. */
  jvmOpts: z.string().max(2048).regex(/^[^$\r\n]*$/, 'No $ or line breaks').optional()
}).strict()
export type ResourceOptions = z.infer<typeof resourceOptionsSchema>

/** Why these options don't fit these limits, or null. */
export function resourceProblem(l: Limits, o: ResourceOptions, primaryService: string | null): string | null {
  if (l.memoryMb === null && o.swapMb !== undefined) return 'Swap needs a memory limit.'
  // Without a limit, a leak in a container that can't be OOM-killed freezes the host.
  if (l.memoryMb === null && o.oomKillDisable) return 'Disabling the OOM killer needs a memory limit.'
  if (l.memoryMb !== null && o.memoryReservationMb !== undefined && o.memoryReservationMb > l.memoryMb) return 'Memory reservation must not exceed the memory limit.'
  if (o.jvmOpts && !primaryService) return 'JVM flags need a primary service.'
  return null
}

/** One service's override block ({} = nothing to change). */
function serviceOverride(l: Limits, o: ResourceOptions, primary: boolean) {
  const svc: Record<string, unknown> = {}
  const resources: Record<string, unknown> = {}
  const limits: Record<string, string> = {}
  if (l.cpus !== null) limits.cpus = String(l.cpus)
  if (l.memoryMb !== null) limits.memory = `${l.memoryMb}M`
  if (Object.keys(limits).length) resources.limits = limits
  if (o.memoryReservationMb !== undefined) resources.reservations = { memory: `${o.memoryReservationMb}M` }
  if (Object.keys(resources).length) svc.deploy = { resources }
  if (o.swapMb !== undefined && l.memoryMb !== null) svc.memswap_limit = `${l.memoryMb + o.swapMb}M`
  if (o.oomKillDisable) svc.oom_kill_disable = true
  if (o.cpuShares !== undefined) svc.cpu_shares = o.cpuShares
  if (o.restart) svc.restart = o.restart
  if (o.stopSignal) svc.stop_signal = o.stopSignal
  if (o.stopGraceSeconds !== undefined) svc.stop_grace_period = `${o.stopGraceSeconds}s`
  if (o.logMaxSizeMb !== undefined || o.logMaxFiles !== undefined) {
    const options: Record<string, string> = {}
    if (o.logMaxSizeMb !== undefined) options['max-size'] = `${o.logMaxSizeMb}m`
    if (o.logMaxFiles !== undefined) options['max-file'] = String(o.logMaxFiles)
    // ponytail: forces json-file; a stack wanting another driver sets logging in its compose and leaves these empty.
    svc.logging = { driver: 'json-file', options }
  }
  if (primary && o.jvmOpts) svc.environment = { JVM_OPTS: o.jvmOpts }
  return svc
}

export interface ExtraPort { port: number, protocol: string }

/**
 * Extra ports (Ports panel) on the primary service: host port = container port, plus CHRONOS_PORT_1..n in port order
 * so start scripts can find them. Compose appends override `ports` to the service's own and merges `environment`.
 */
function extraPortsOverride(extras: ExtraPort[]) {
  const sorted = [...extras].sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol))
  return {
    ports: sorted.map(p => `${p.port}:${p.port}/${p.protocol}`),
    environment: Object.fromEntries(sorted.map((p, i) => [`CHRONOS_PORT_${i + 1}`, String(p.port)]))
  }
}

/**
 * chronos.override.yml: limits + options on the target services, extra ports on the primary, internal ports and shared
 * networks from `layout`, custom `env` per service. Empty services map when nothing is set.
 */
export function resourceOverride(targets: string[], l: Limits, o: ResourceOptions = {}, primaryService: string | null = null, extras: ExtraPort[] = [], layout: Layout = { ports: {}, networks: {}, external: [] }, env: Record<string, Record<string, string>> = {}): string {
  const services: Record<string, Record<string, unknown>> = Object.fromEntries(targets.map(s => [s, serviceOverride(l, o, s === primaryService)] as const).filter(([, v]) => Object.keys(v).length))
  const extra = primaryService && extras.length ? extraPortsOverride(extras) : null
  if (primaryService && extra) {
    const svc = services[primaryService] ?? {}
    services[primaryService] = { ...svc, ports: extra.ports, environment: { ...(svc.environment as object | undefined), ...extra.environment } }
  }
  // Internal ports: the service's list is replaced, so the extra ports go into the replacement too.
  for (const [name, kept] of Object.entries(layout.ports)) {
    services[name] = { ...services[name], ports: [...kept, ...(name === primaryService && extra ? extra.ports : [])] }
  }
  for (const [name, nets] of Object.entries(layout.networks)) services[name] = { ...services[name], networks: nets }
  // Custom env (already filtered to existing services and $-escaped, see escapeEnv) goes last: it wins over JVM_OPTS.
  for (const [name, vars] of Object.entries(env)) {
    // Double-quoted: compose's YAML parser reads some unquoted strings (1_000, 0b101) as numbers.
    const quoted = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, Object.assign(new Scalar(v), { type: Scalar.QUOTE_DOUBLE })]))
    services[name] = { ...services[name], environment: { ...(services[name]?.environment as object | undefined), ...quoted } }
  }
  const networks = Object.fromEntries(layout.external.map(n => [n, { external: true }]))
  const doc = new Document(layout.external.length ? { services, networks } : { services }, { aliasDuplicateObjects: false })
  for (const name of Object.keys(layout.ports)) {
    const seq = doc.getIn(['services', name, 'ports'], true) as YAMLSeq
    seq.tag = seq.items.length ? '!override' : '!reset'
  }
  return `# Written by Chronos from the stack's Resources, Ports, Networks and Environment settings. Do not edit.
${doc.toString()}`
}
