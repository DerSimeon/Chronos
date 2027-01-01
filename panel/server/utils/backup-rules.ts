import { Document, Scalar, parse, type YAMLSeq } from 'yaml'
import type { Layout } from './network-rules'
import * as z from 'zod'

/** Pure rules for retention and the resource budget (no Nitro imports, so unit tests load this directly). */

export interface Retention {
  keepLast?: number
  keepDays?: number
}

/**
 * Backups to delete: beyond the newest `keepLast`, or older than `keepDays`. Pinned, unfinished and off-site-only
 * backups never go and don't use up a keepLast slot. No rule = keep everything.
 */
export function toPrune<B extends { id: string, createdAt: Date, pinned: boolean, status: string, offsiteOnly?: boolean }>(backups: B[], r: Retention, now = new Date()): B[] {
  const candidates = backups.filter(b => !b.pinned && !b.offsiteOnly && b.status === 'ok').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  const cutoff = r.keepDays ? now.getTime() - r.keepDays * 86_400_000 : null
  return candidates.filter((b, i) => (r.keepLast !== undefined && i >= r.keepLast) || (cutoff !== null && b.createdAt.getTime() < cutoff))
}

/**
 * A path under volumes/ for a backup filter: plain segments (no "", ".", ".." or control characters) and no tar
 * wildcard characters, so it can only ever name that one path. A trailing slash is dropped.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what a segment must not hold
const BAD_SEGMENT = /[\x00-\x1f\\*?[\]]/
export const filterPath = z.string().trim().max(512).transform(p => p.replace(/\/+$/, ''))
  .refine(p => p.split('/').every(s => s !== '' && s !== '.' && s !== '..' && !BAD_SEGMENT.test(s)), 'A path under volumes/ like world or plugins/x: no "..", no leading /, no wildcards')

/** Stack-wide backup settings (Stack.backupPolicy). */
export const backupPolicySchema = z.object({
  /** Most finished backups to keep per kind; absent or null = no limit. */
  limits: z.object({
    files: z.number().int().min(1).max(10_000).nullish(),
    pg: z.number().int().min(1).max(10_000).nullish()
  }).prefault({}),
  /** At the limit: delete the oldest unpinned backups of that kind after a new one is saved, or refuse new backups. */
  rule: z.enum(['delete_oldest', 'stop']).default('delete_oldest'),
  /** Pinned backups count towards the limit (they are still never deleted). */
  countPinned: z.boolean().default(false),
  /** files backups: everything except `paths`, or only `paths`. The template's own excludes always apply on top. */
  filter: z.object({
    mode: z.enum(['exclude', 'include']).default('exclude'),
    paths: z.array(filterPath).max(100).default([])
  }).prefault({}),
  /** Back up on every restart and redeploy, while the stack is stopped and before staged files apply. Absent or null = off. */
  restart: z.object({
    /** Skip it when the last good one is younger than this; 0 = every restart. */
    minHours: z.number().min(0).max(8760).default(0),
    /** Send it off-site once the server runs again. */
    offsite: z.boolean().default(false),
    /** Stack whose databases are dumped at the same moment (the app's database lives there). */
    pgStackId: z.uuid().nullish()
  }).nullish(),
  /** Days to keep off-site copies, also after the local file was pruned. Absent or null = they go with the local file. */
  offsiteDays: z.number().int().min(1).max(3650).nullish()
}).refine(p => p.filter.mode === 'exclude' || p.filter.paths.length > 0, { message: 'Name at least one path to back up', path: ['filter', 'paths'] })
export type BackupPolicy = z.infer<typeof backupPolicySchema>

/** Restarts on a daily timer drift by seconds: without the slack, "every 24 h" would skip every other day. */
const RESTART_SLACK_MS = 10 * 60_000

/** Whether a restart makes a new backup: `last` = when the last good restart backup was made. */
export function restartBackupDue(last: Date | null | undefined, minHours: number, now = new Date()): boolean {
  return !last || now.getTime() - last.getTime() >= minHours * 3_600_000 - RESTART_SLACK_MS
}

type OffsiteBackup = { pinned: boolean, createdAt: Date, offsiteSnapshot: string | null, offsiteAt: Date | null, offsiteOnly: boolean }
const offsitePast = (b: OffsiteBackup, days: number, now: Date) => (b.offsiteAt ?? b.createdAt).getTime() < now.getTime() - days * 86_400_000

/** Whether pruning the local file leaves the backup as an off-site-only one: a recorded copy still inside its period. */
export function keepsOffsite(b: OffsiteBackup, p: BackupPolicy, now = new Date()): boolean {
  return !!p.offsiteDays && !!b.offsiteSnapshot && !offsitePast(b, p.offsiteDays, now)
}

/** Backups whose off-site copy is past the period. Pinned ones stay; no period = none. */
export function offsiteExpired<B extends OffsiteBackup>(backups: B[], p: BackupPolicy, now = new Date()): B[] {
  return p.offsiteDays ? backups.filter(b => !b.pinned && (b.offsiteSnapshot || b.offsiteOnly) && offsitePast(b, p.offsiteDays!, now)) : []
}

type LimitBackup = { kind: string, status: string, pinned: boolean, createdAt: Date, offsiteOnly?: boolean }
const limitState = <B extends LimitBackup>(backups: B[], p: BackupPolicy, kind: 'files' | 'pg') => {
  const ok = backups.filter(b => b.kind === kind && b.status === 'ok' && !b.offsiteOnly)
  return {
    limit: p.limits[kind] ?? null,
    counted: ok.filter(b => p.countPinned || !b.pinned).length,
    deletable: ok.filter(b => !b.pinned).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  }
}

/** Why one more backup of `kind` may not be made, or null. delete_oldest only refuses when pinned backups fill the limit. */
export function limitRefusal(backups: LimitBackup[], p: BackupPolicy, kind: 'files' | 'pg'): string | null {
  const { limit, counted, deletable } = limitState(backups, p, kind)
  if (limit === null || counted + 1 <= limit) return null
  if (p.rule === 'stop') return `Backup limit reached (${limit} ${kind} backups): delete some or raise the limit`
  if (deletable.length < counted + 1 - limit) return `Backup limit reached (${limit} ${kind} backups) and the rest are pinned: unpin or delete some, or raise the limit`
  return null
}

/** delete_oldest: the oldest unpinned backups of `kind` to delete so the counted ones fit the limit again. */
export function limitPrune<B extends LimitBackup>(backups: B[], p: BackupPolicy, kind: 'files' | 'pg'): B[] {
  const { limit, counted, deletable } = limitState(backups, p, kind)
  if (limit === null || p.rule !== 'delete_oldest') return []
  return deletable.slice(0, Math.max(0, counted - limit))
}

/**
 * Exclude list for an include filter: at every level of the tree, the siblings of the kept paths. `list(dir)`
 * names a directory's entries ("" = volumes/) and whether each is a real directory (links are not followed).
 * A kept path that is missing, or runs through something that is not a directory, is reported in `missing`.
 */
export async function includeExcludes(keep: string[], list: (dir: string) => Promise<{ name: string, dir: boolean }[]>) {
  const exclude: string[] = []
  const missing: string[] = []
  const walk = async (dir: string, wanted: string[][]) => {
    if (wanted.some(w => !w.length)) return // the whole of `dir` is kept
    const entries = await list(dir)
    const heads = new Map<string, string[][]>()
    for (const w of wanted) heads.set(w[0]!, [...(heads.get(w[0]!) ?? []), w.slice(1)])
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      const rest = heads.get(e.name)
      heads.delete(e.name)
      if (!rest) exclude.push(rel)
      else if (rest.some(r => !r.length)) continue // kept whole, file or directory
      else if (e.dir) await walk(rel, rest)
      else {
        exclude.push(rel) // a deeper path was asked for, but this is no directory
        missing.push(...rest.map(r => [rel, ...r].join('/')))
      }
    }
    for (const [name, rest] of heads) missing.push(...rest.map(r => [dir, name, ...r].filter(Boolean).join('/')))
  }
  await walk('', keep.map(k => k.split('/')))
  return { exclude, missing }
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
 * networks from `layout`, custom `env` and `healthchecks` per service. Empty services map when nothing is set.
 */
export function resourceOverride(targets: string[], l: Limits, o: ResourceOptions = {}, primaryService: string | null = null, extras: ExtraPort[] = [], layout: Layout = { ports: {}, networks: {}, external: [] }, env: Record<string, Record<string, string>> = {}, healthchecks: Record<string, object> = {}): string {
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
  for (const [name, healthcheck] of Object.entries(healthchecks)) services[name] = { ...services[name], healthcheck }
  const networks = Object.fromEntries(layout.external.map(n => [n, { external: true }]))
  const doc = new Document(layout.external.length ? { services, networks } : { services }, { aliasDuplicateObjects: false })
  for (const name of Object.keys(layout.ports)) {
    const seq = doc.getIn(['services', name, 'ports'], true) as YAMLSeq
    seq.tag = seq.items.length ? '!override' : '!reset'
  }
  return `# Written by Chronos from the stack's Resources, Ports, Networks and Environment settings. Do not edit.
${doc.toString()}`
}
