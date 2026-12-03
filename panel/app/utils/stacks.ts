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
