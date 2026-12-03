import { parse, stringify } from 'yaml'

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

/** chronos.override.yml: deploy.resources.limits on the target services. Empty services map when unlimited. */
export function resourceOverride(targets: string[], l: Limits): string {
  const limits: Record<string, string> = {}
  if (l.cpus !== null) limits.cpus = String(l.cpus)
  if (l.memoryMb !== null) limits.memory = `${l.memoryMb}M`
  const services = Object.keys(limits).length
    ? Object.fromEntries(targets.map(s => [s, { deploy: { resources: { limits } } }]))
    : {}
  return `# Written by Chronos from the stack's Resources settings. Do not edit.\n${stringify({ services })}`
}
