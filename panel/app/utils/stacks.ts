export interface StackVar {
  key: string
  /** null = stored secret, unchanged unless a new value is typed */
  value: string | null
  secret: boolean
}

/** Mirrors resourceOptionsSchema (server/utils/backup-rules.ts). Omitted = default. */
export interface ResourceOptions {
  memoryReservationMb?: number
  swapMb?: number
  oomKillDisable?: boolean
  cpuShares?: number
  restart?: 'no' | 'always' | 'on-failure' | 'unless-stopped'
  stopSignal?: string
  stopGraceSeconds?: number
  logMaxSizeMb?: number
  logMaxFiles?: number
  jvmOpts?: string
}

/** GET /stacks/:id/secrets: names only. */
export interface StackSecrets {
  slug: string
  configured: boolean
  /** Template stacks: custom secret keys (each also a secret env of the same name); null otherwise. */
  custom: string[] | null
  own: { key: string, sharedWith: { id: string, slug: string, name: string }[] }[]
  shared: { slug: string, name: string, key: string }[]
  files: { path: string, writable: boolean }[]
  env: { name: string, ref: string }[]
}

export const secretRef = (slug: string, key: string) => `\${secret:${slug}/${key}}`

/** kind: var = template setting, compose = published in the compose file, extra = added on the Ports panel. */
export interface StackPort { key: string, port: number, protocol: string, kind: 'var' | 'compose' | 'extra', purpose: string }

export interface Stack {
  id: string
  slug: string
  name: string
  compose: string
  unsafe: boolean
  staging: boolean
  templateSlug: string | null
  primaryService: string | null
  cpuLimit: number | null
  memoryLimitMb: number | null
  resourceOptions: ResourceOptions
  ports?: StackPort[]
  /** Template port variables published to no host port */
  internalPorts: string[]
  backupRecipients: string[]
  /** Shared networks the stack's services join */
  networks: string[]
  /** Custom plain env per service */
  env: Record<string, Record<string, string>>
  /** Service names in the compose file */
  services: string[]
  createdAt: string
  updatedAt: string
  vars?: StackVar[]
}

export interface Network {
  name: string
  dockerName: string
  createdAt: string
  stacks: { id: string, slug: string, name: string, primaryService: string | null }[]
}

export interface Container {
  name: string
  service: string
  state: string
  status: string
  health: string | null
  image: string
  ports: { host: string, published: number, target: number, protocol: string }[]
}

/** Annunciator state of a container: nominal / caution / fault / off. */
export function lampState(c?: Pick<Container, 'state' | 'status' | 'health'>): 'ok' | 'caution' | 'fault' | 'off' {
  if (!c) return 'off'
  // Exit 0 = finished (one-shot services like migrations) or stopped cleanly.
  if (c.state === 'exited' && c.status.startsWith('Exited (0)')) return 'off'
  if (c.state === 'exited' || c.state === 'dead' || c.health === 'unhealthy') return 'fault'
  if (c.state === 'running' && (!c.health || c.health === 'healthy')) return 'ok'
  return 'caution'
}

export type Lamp = ReturnType<typeof lampState>

/** Classes per annunciator state: outlined when nominal, filled on caution/fault, dashed when off. */
export const lampTone = {
  ok: { lamp: 'bg-success', tile: 'border-default', text: 'text-highlighted' },
  caution: { lamp: 'bg-warning', tile: 'border-warning bg-warning/10', text: 'text-warning' },
  fault: { lamp: 'bg-error lamp-fault', tile: 'border-error bg-error/12', text: 'text-error' },
  off: { lamp: 'bg-(--ui-text-dimmed)', tile: 'border-default border-dashed', text: 'text-muted' }
} as const

/** Worst state of a stack's containers; 'off' when none exist. */
export function stackLamp(cs: Container[]): Lamp {
  if (!cs.length) return 'off'
  const order: Lamp[] = ['fault', 'caution', 'ok', 'off']
  return order.find(l => cs.some(c => lampState(c) === l)) ?? 'off'
}

type Translate = (key: string, params?: Record<string, unknown>) => string

/** Containers behind a stack's caution/fault, worst first. */
export function stackIssues(cs: Container[]) {
  return (['fault', 'caution'] as const).flatMap(lamp => cs.filter(c => lampState(c) === lamp).map(container => ({ lamp, container })))
}

/** Why a container is in caution/fault, in plain words; Docker's own status when there is no better text. */
export function lampReason(t: Translate, c: Pick<Container, 'state' | 'status' | 'health'>): string {
  const code = /^(?:Exited|Restarting) \((\d+)\)/.exec(c.status)?.[1]
  if (c.state === 'exited' && code) return code === '137' ? t('reason.killed') : t('reason.exited', { code })
  if (c.state === 'restarting') return code ? t('reason.restartingCode', { code }) : t('reason.restarting')
  if (c.state === 'dead') return t('reason.dead')
  if (c.state === 'paused') return t('reason.paused')
  if (c.health === 'unhealthy') return t('reason.unhealthy')
  if (c.health === 'starting') return t('reason.starting')
  return c.status || c.state
}

/** One line for lists: the worst service and why, plus how many more; '' when nothing is wrong. */
export function issueSummary(t: Translate, cs: Container[]): string {
  const [first, ...rest] = stackIssues(cs)
  if (!first) return ''
  const text = `${first.container.service}: ${lampReason(t, first.container)}`
  return rest.length ? `${text} ${t('reason.more', { n: rest.length })}` : text
}

/** "Up 3 hours (healthy)" -> "UP 3H"; "Exited (137) 2 minutes ago" -> "EXIT 137". */
export function shortStatus(c: Pick<Container, 'status' | 'state'>) {
  const up = /^Up (?:About )?(?:an? )?(\d+)?\s*(second|minute|hour|day|week|month)/i.exec(c.status)
  if (up) return `UP ${up[1] ?? 1}${up[2]![0]!.toUpperCase()}`
  const exited = /^Exited \((\d+)\)/.exec(c.status)
  if (exited) return `EXIT ${exited[1]}`
  return c.state.toUpperCase()
}

export interface JobRun {
  id: string
  action: string
  status: 'running' | 'success' | 'failed' | 'skipped'
  trigger: 'manual' | 'schedule'
  scheduleId: string | null
  actorName: string | null
  exitCode: number | null
  output?: string
  startedAt: string
  finishedAt: string | null
}

export interface LintIssue {
  path: string
  message: string
}

/** Compose linter issues from a 422 response, if that's what the error is. */
export function lintIssues(e: unknown): LintIssue[] {
  return (e as { data?: { data?: { issues?: LintIssue[] } } }).data?.data?.issues ?? []
}

/** Vars as the API expects them: unchanged secrets are sent without a value. */
export function varsPayload(vars: StackVar[]) {
  return vars.filter(v => v.key).map(v => (v.value === null ? { key: v.key, secret: v.secret } : { key: v.key, value: v.value, secret: v.secret }))
}

export const runColor = { running: 'info', success: 'success', failed: 'error' } as const

export interface TemplateVariable {
  key: string
  label: string
  description?: string
  type: 'string' | 'number' | 'boolean' | 'select' | 'port' | 'secret'
  default?: string | number | boolean
  required: boolean
  options?: string[]
  min?: number
  max?: number
  generate: boolean
}

export interface Template {
  slug: string
  name: string
  description: string
  kind: 'server' | 'service'
  icon: string
  primaryService?: string
  console: boolean
  variables: TemplateVariable[]
  configFiles: { path: string, label: string }[]
  compose: string
}

export type TemplateValues = Record<string, string | number | boolean>

/** Form values: stored stack vars if any, else template defaults. Secrets start empty (= keep / generate). */
export function templateValues(t: Template, vars: StackVar[] = []): TemplateValues {
  const stored = Object.fromEntries(vars.map(v => [v.key, v.value]))
  return Object.fromEntries(t.variables.map((v) => {
    // Empty port = "default if free, else any free port"; a typed port must be free.
    if (v.type === 'secret' || (v.type === 'port' && !vars.length)) return [v.key, '']
    const s = stored[v.key]
    if (s !== undefined && s !== null) return [v.key, v.type === 'boolean' ? s === 'true' : s]
    return [v.key, v.default ?? (v.type === 'boolean' ? false : '')]
  }))
}

// ECMA-48: CSI (params 0-?, intermediates space-/, final @-~, e.g. JLine's `ESC[?2026$p` mode queries),
// OSC ended by BEL or ST, then any other ESC + intermediates + final byte (`ESC=`, `ESC(B`).
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]/g
/**
 * One log line as a terminal shows it: no escape codes, and a carriage return overwrites what came before it.
 * null = drop: console prompt redraws (JLine's `>` on TTY servers like Paper/Velocity) carry no output.
 */
export function cleanLogLine(line: string): string | null {
  const ts = /^\d{4}-\d\d-\d\dT\S+Z /.exec(line)?.[0] ?? ''
  // SSE turns a bare \r into a line break, so a \n inside one event counts as a carriage return too.
  const text = (line.slice(ts.length).replace(ANSI, '').split(/[\r\n]/).filter(Boolean).pop() ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  // Prompt redraws look like `>....` or `>....=>....` (JLine's prompt plus cursor moves).
  if (/^>[>.=\s]*$/.test(text)) return null
  return ts + text
}

export interface LogLine { time: string, level: string, text: string, tone: 'error' | 'warn' | null }

/**
 * Splits a cleaned line into time, level and text. Uses the program's own `[HH:MM:SS LEVEL]:` prefix
 * (Minecraft/Velocity style) when present, else the time from Docker's timestamp.
 */
export function toLogLine(line: string): LogLine {
  const docker = /^\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)\S*Z (.*)$/.exec(line)
  let time = docker ? docker[1]! : ''
  let text = docker ? docker[2]! : line
  let level = ''
  const own = /^\[(\d\d:\d\d:\d\d)\s+([A-Z]+)\]:?\s?(.*)$/.exec(text)
  if (own) [, time, level, text] = own as unknown as [string, string, string, string]
  const probe = `${level} ${text}`
  const tone = /\b(ERROR|SEVERE|FATAL)\b|Exception\b/.test(probe) ? 'error' : /\bWARN(ING)?\b/.test(probe) ? 'warn' : null
  return { time, level, text, tone }
}

/** Table column meta: hidden below `sm`, so phone tables keep name, state and actions without sideways scrolling. */
export const wideOnly = { class: { th: 'max-sm:hidden', td: 'max-sm:hidden' } }

/** Status text colour per state (dots use lampTone[l].lamp). */
export const lampText = { ok: 'text-success', caution: 'text-warning', fault: 'text-error', off: 'text-muted' } as const

/** Published host ports of a stack's containers, deduplicated: ["25565/tcp"]. */
export function stackPorts(cs: Container[]) {
  return [...new Set(cs.flatMap(c => c.ports.map(p => `${p.published}/${p.protocol}`)))]
}

export const FLEET_FILTERS = ['all', 'running', 'attention', 'stopped'] as const
export type FleetFilter = typeof FLEET_FILTERS[number]
export function matchesFilter(lamp: Lamp, f: FleetFilter) {
  return f === 'all' || (f === 'running' && lamp === 'ok') || (f === 'attention' && (lamp === 'caution' || lamp === 'fault')) || (f === 'stopped' && lamp === 'off')
}
