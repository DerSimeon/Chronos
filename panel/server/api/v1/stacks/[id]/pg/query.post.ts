import * as z from 'zod'

const body = z.object({
  database: z.string().min(1).max(63),
  // The whole text goes to the audit log: no NUL (ends a protocol string early) or lone surrogates (jsonb refuses them).
  sql: z.string().trim().min(1).max(20_000).refine(s => !s.includes('\0') && s.isWellFormed(), 'Invalid characters'),
  maxRows: z.number().int().min(1).max(QUERY_MAX_ROWS).default(100)
})

/**
 * One read-only statement (MCP query_database) as the role an admin configured for this stack. That role's rights are
 * the barrier; the caller picks neither the role nor another database. Every query is audited with its text, never
 * with result rows or Postgres' message (it can quote values): only the SQLSTATE.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'database:query')
  const input = await readValidatedBody(event, body.parse)
  const access = queryAccessOf(stack)
  const started = Date.now()
  const log = (result: 'ok' | 'denied' | 'error', extra: Record<string, unknown>) => audit(event, {
    action: 'pg.query', result, resourceType: 'stack', resourceId: stack.id,
    detail: { database: input.database, role: access?.role ?? null, sql: input.sql, durationMs: Date.now() - started, ...extra }
  })
  try {
    const { database } = requireQueryAccess(stack)
    if (input.database !== database) {
      throw createError({ statusCode: 403, statusMessage: `Only database ${database} may be queried on this stack`.replace(/[^\x20-\x7E]/g, '?'), data: { code: 'database_not_allowed' } })
    }
    const r = await runPgQuery(stack, access!, input.sql, input.maxRows)
    await log('ok', { rows: r.rows.length, truncated: r.truncated })
    return { database, role: access!.role, columns: r.columns, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated !== null, truncatedBy: r.truncated }
  } catch (e) {
    const err = e as { statusCode?: number, data?: { code?: string, sqlstate?: string } }
    await log(err.statusCode === 403 ? 'denied' : 'error', { rows: 0, error: err.data?.code ?? 'internal', sqlstate: err.data?.sqlstate })
    throw e
  }
})
