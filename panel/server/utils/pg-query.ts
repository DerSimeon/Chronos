import type { PgStack } from './pg'
import type { QueryAccess } from './pg-sql'
import { PgQueryError } from '../node/driver'

/** Read-only queries (query_database, describe_database): limits and error mapping. The rules are in pg-sql.ts, the client in node/local/pg-query.ts. */

export const QUERY_TIMEOUT_MS = 10_000
export const QUERY_MAX_ROWS = 1000
/** Rows as JSON; they end up in an agent's context. */
export const QUERY_MAX_BYTES = 256 * 1024
/** At once per stack, so queries can't take a database's connections (or all of the role's own limit). */
const QUERY_PARALLEL = 2
// ponytail: counted in this process, which is the only one (jobs and schedules rely on that too).
const running = new Map<string, number>()

/** The configured role and database, or 409 when an admin has not set them. */
export function requireQueryAccess(stack: PgStack): QueryAccess {
  const access = queryAccessOf(stack)
  if (!access) throw createError({ statusCode: 409, statusMessage: 'Queries are not switched on for this stack: an admin has to pick a read-only role and a database (Databases tab)', data: { code: 'query_not_configured' } })
  return access
}

/** Runs `sql` (or only checks the role without it) with the panel's limits. */
export async function runPgQuery(stack: PgStack, access: QueryAccess, sql?: string, maxRows = QUERY_MAX_ROWS) {
  const pg = await requirePgTarget(stack)
  const n = running.get(stack.id) ?? 0
  if (n >= QUERY_PARALLEL) throw createError({ statusCode: 429, statusMessage: 'Other queries are still running on this stack; try again in a moment', data: { code: 'busy' } })
  running.set(stack.id, n + 1)
  try {
    return await useNode(stack.nodeId).pg.query(stack.slug, pg.service, { ...access, sql, maxRows, timeoutMs: QUERY_TIMEOUT_MS, maxBytes: QUERY_MAX_BYTES })
  } catch (e) {
    if (e instanceof PgQueryError) {
      throw createError({
        statusCode: { postgres: 422, role: 409, auth: 409, connect: 503, timeout: 504 }[e.kind],
        // Printable ASCII: the message can quote any text from the query, and this becomes an HTTP status line.
        statusMessage: scrubPg(e.message).replace(/\s+/g, ' ').replace(/[^\x20-\x7E]/g, '?').slice(0, 500),
        data: { code: `query_${e.kind}`, sqlstate: e.sqlstate }
      })
    }
    if (/is not running/.test((e as Error).message)) throw createError({ statusCode: 409, statusMessage: 'Start the stack first', data: { code: 'stack_not_running' } })
    throw e
  } finally {
    const left = running.get(stack.id)! - 1
    if (left) running.set(stack.id, left)
    else running.delete(stack.id)
  }
}
