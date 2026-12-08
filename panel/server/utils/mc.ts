import * as z from 'zod'

/** The Velocity plugin reports every ~5 s; a report older than this shows the proxy as stale. */
export const MC_STALE_MS = 30_000

const label = z.string().trim().min(1).max(64)

/** What the Velocity plugin POSTs: proxy player count and every registered backend. */
export const mcReportSchema = z.object({
  online: z.number().int().min(0).max(1_000_000),
  servers: z.array(z.object({
    name: label,
    address: z.string().max(255),
    online: z.boolean(),
    players: z.array(z.string().trim().min(1).max(32)).max(10_000)
  })).max(200)
})

export type McReport = z.infer<typeof mcReportSchema>

/** Last report, in memory only: player names never reach the DB or the audit log. */
let last: { report: McReport, at: number } | null = null

/** Stores a report; true when the proxy (re)connects (no report before, or the previous one was stale). */
export function storeMcReport(report: McReport, now = Date.now()) {
  const reconnect = !last || now - last.at > MC_STALE_MS
  last = { report, at: now }
  return reconnect
}

/** What GET /mc returns: null before the first report. */
export function mcView(now = Date.now()) {
  if (!last) return null
  return { ...last.report, at: new Date(last.at).toISOString(), stale: now - last.at > MC_STALE_MS }
}
