import { afterAll, describe, expect, it } from 'vitest'

/**
 * query_database through a running panel with Docker (starts a throwaway postgres stack):
 *   CHRONOS_PG_IT=1 CHRONOS_SMOKE_URL=... CHRONOS_SMOKE_PASSWORD=... bunx vitest run test/int/pg-query-api.test.ts
 */
const URL_ = process.env.CHRONOS_SMOKE_URL?.replace(/\/+$/, '')
const tag = Date.now().toString(36)
let cookie = ''

async function call(method: string, path: string, body?: unknown, bearer?: string) {
  const r = await fetch(URL_ + path, { method, headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream', ...(bearer ? { authorization: `Bearer ${bearer}` } : { cookie }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json }
}
const tool = async (bearer: string, name: string, args: object) =>
  (await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, bearer)).json.result as { isError?: boolean, content: { text: string }[] }

describe.skipIf(!URL_ || !process.env.CHRONOS_PG_IT)('query_database via the panel', { timeout: 120_000 }, () => {
  let id = ''
  let slug = ''
  let query = ''
  let read = ''
  const api = (method: string, p: string, body?: unknown, bearer?: string) => call(method, `/api/v1/stacks/${id}${p}`, body, bearer)
  const access = (role: string, database = 'app') => api('PUT', '/pg/query-access', { access: { role, database } })

  afterAll(async () => {
    if (id) await call('DELETE', `/api/v1/stacks/${id}?purge=true`)
  }, 60_000)

  it('setup: a database stack, a read-only role and two tokens', async () => {
    const r = await fetch(`${URL_}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const s = await call('POST', '/api/v1/stacks', { template: 'postgres', name: `pgquery-${tag}`, values: { POSTGRES_USER: 'app', POSTGRES_DB: 'app' } })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    ;({ id, slug } = s.json)
    expect((await api('POST', '/up')).status).toBe(202)
    // reader: made by the panel (schema mode), so the test needs no SQL access of its own.
    let made = { status: 0, json: {} as unknown }
    for (let i = 0; i < 60 && made.status !== 200; i++) {
      made = await api('POST', '/pg/logins', { name: 'reader' })
      if (made.status !== 200) await new Promise(r => setTimeout(r, 1000))
    }
    expect(made.status, JSON.stringify(made.json)).toBe(200)
    const token = async (scopes: string[]) => (await call('POST', '/api/v1/tokens', { name: `pgq-${tag}`, scopes, expiresInDays: 1 })).json.token as string
    query = await token(['stack:read', 'database:query'])
    read = await token(['stack:read', 'database:read', 'database:write', 'stack:edit'])
    expect(query && read).toBeTruthy()
  })

  it('refuses until an admin has configured it', async () => {
    const r = await tool(query, 'query_database', { stack: slug, database: 'app', sql: 'SELECT 1' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toMatch(/^409: Queries are not switched on/)
    expect((await tool(query, 'describe_database', { stack: slug })).content[0]!.text).toMatch(/^409/)
  })

  it('a superuser or unknown role cannot be configured, nor by a database:query holder', async () => {
    expect((await access('app')).status).toBe(409)
    expect((await access('nobody')).status).toBe(422)
    expect((await access('reader', 'nope')).status).toBe(422)
    expect((await api('PUT', '/pg/query-access', { access: { role: 'reader', database: 'app' } }, query)).status).toBe(403)
    expect((await api('GET', '/pg')).json.queryAccess).toBeNull()
    expect((await access('reader')).json).toEqual({ access: { role: 'reader', database: 'app' } })
    expect((await api('GET', '/pg')).json.queryAccess).toEqual({ role: 'reader', database: 'app' })
  })

  it('without database:query: 403, also with database:read and database:write', async () => {
    const r = await tool(read, 'query_database', { stack: slug, database: 'app', sql: 'SELECT 1' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toBe('403: Missing scope database:query')
    expect((await tool(read, 'describe_database', { stack: slug })).content[0]!.text).toBe('403: Missing scope database:query')
    expect((await api('POST', '/pg/query', { database: 'app', sql: 'SELECT 1' }, read)).status).toBe(403)
  })

  it('answers columns, rows and the cut-off flag', async () => {
    const r = await tool(query, 'query_database', { stack: slug, database: 'app', sql: 'SELECT session_user AS who, generate_series(1, 5) AS n', maxRows: 2 })
    expect(JSON.parse(r.content[0]!.text)).toEqual({ database: 'app', role: 'reader', columns: ['who', 'n'], rows: [['reader', '1'], ['reader', '2']], rowCount: 2, truncated: true, truncatedBy: 'rows' })
    expect(JSON.parse((await tool(query, 'describe_database', { stack: slug })).content[0]!.text)).toEqual({ database: 'app', role: 'reader', tables: [], truncated: false })
  })
  it('another database, two statements and non-ASCII errors are plain refusals', async () => {
    const err = async (sql: string, database = 'app') => (await tool(query, 'query_database', { stack: slug, database, sql })).content[0]!.text
    expect(await err('SELECT 1', 'postgres')).toMatch(/^403: Only database app/)
    expect(await err('SELECT 1; SELECT 2')).toMatch(/^422: cannot insert multiple commands.*42601/)
    expect(await err('SELECT "größe名"')).toMatch(/^422: column .* does not exist/)
    expect((await api('POST', '/pg/query', { database: 'app', sql: 'SELECT 1\0' })).status).toBe(400)
  })
  it('a third query at once gets 429', async () => {
    const rs = await Promise.all([1, 2, 3].map(() => api('POST', '/pg/query', { database: 'app', sql: 'SELECT pg_sleep(1)' })))
    expect(rs.map(r => r.status).sort()).toEqual([200, 200, 429])
  })

  it('audits every query with its SQL and never the rows', async () => {
    await api('POST', '/pg/query', { database: 'app', sql: 'SELECT \'row-\' || \'value\' AS v' }, query)
    const events = JSON.stringify((await call('GET', '/api/v1/audit?limit=100')).json)
    expect(events).toContain('SELECT \'row-\' || \'value\' AS v')
    expect(events).not.toContain('row-value')
    expect(events).toMatch(/"action":"pg\.query"/)
    expect(events).toMatch(/"durationMs":\d+/)
  })

  it('switching it off refuses again', async () => {
    expect((await api('PUT', '/pg/query-access', { access: null })).status).toBe(200)
    expect((await api('POST', '/pg/query', { database: 'app', sql: 'SELECT 1' }, query)).status).toBe(409)
  })
})
