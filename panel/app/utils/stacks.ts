export interface StackVar {
  key: string
  /** null = stored secret, unchanged unless a new value is typed */
  value: string | null
  secret: boolean
}

export interface Stack {
  id: string
  slug: string
  name: string
  compose: string
  unsafe: boolean
  templateSlug: string | null
  primaryService: string | null
  ports?: { key: string, port: number, protocol: string }[]
  createdAt: string
  updatedAt: string
  vars?: StackVar[]
}

export interface JobRun {
  id: string
  action: string
  status: 'running' | 'success' | 'failed'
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

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g
/**
 * One log line as a terminal shows it: no escape codes, and a carriage return overwrites what came before it.
 * null = drop: console prompt redraws (JLine's `>` on TTY servers like Paper/Velocity) carry no output.
 */
export function cleanLogLine(line: string): string | null {
  const ts = /^\d{4}-\d\d-\d\dT\S+Z /.exec(line)?.[0] ?? ''
  const text = (line.slice(ts.length).replace(ANSI, '').split('\r').filter(Boolean).pop() ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  // Prompt redraws look like `>....` or `>....=>....` (JLine's prompt plus cursor moves).
  if (/^>[>.=\s]*$/.test(text)) return null
  return ts + text
}
