import { Cron } from 'croner'

/** Why a cron expression or timezone is unusable, or null if it is fine. 5 fields only: no per-second schedules. */
export function cronProblem(cron: string, tz: string): string | null {
  if (cron.trim().split(/\s+/).length !== 5) return 'Use 5 fields: minute hour day month weekday'
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
  } catch {
    return `Unknown timezone ${tz}`
  }
  try {
    new Cron(cron, { paused: true, timezone: tz })
  } catch (e) {
    return (e as Error).message.replace(/^CronPattern: /, '')
  }
  return null
}

/** The next `n` fire times after `from` (a fixed clock in tests). Empty if the expression is invalid. */
export function nextRuns(cron: string, tz: string, n = 5, from = new Date()): Date[] {
  if (cronProblem(cron, tz)) return []
  return new Cron(cron, { paused: true, timezone: tz }).nextRuns(n, from)
}
