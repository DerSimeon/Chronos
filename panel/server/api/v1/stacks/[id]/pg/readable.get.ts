/** Tables and columns the stack's query role can read (MCP describe_database), asked as that role. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'database:query')
  const access = requireQueryAccess(stack)
  const r = await runPgQuery(stack, access, readableColumnsSql, 10_000)
  return { database: access.database, role: access.role, tables: readableTables(r.rows), truncated: r.truncated !== null }
})
