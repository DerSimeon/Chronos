/** Databases and logins of a Postgres stack. `available: false` when the template has no database, `running: false` while it is stopped. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  await requireScope(event, 'database:read', stack.id)
  const pg = await pgTarget(stack)
  if (!pg) return { available: false as const }
  const base = { available: true as const, database: pg.db, superuser: pg.user, queryAccess: queryAccessOf(stack) }
  let inv
  try {
    inv = await pgInventory(stack, pg)
  } catch (e) {
    if ((e as { data?: { code?: string } }).data?.code === 'stack_not_running') return { ...base, running: false as const }
    throw e
  }
  const p = await requirePrincipal(event)
  const env = (await usePrisma().secretEnv.findMany({ where: { ref: { startsWith: `${stack.slug}/${DB_VAR_PREFIX}` } }, include: { stack: { select: { id: true, slug: true, name: true } } } }))
    .filter(e => coversResources(p.resourceIds, [e.stack.id])) // stacks the caller can't see stay unnamed
  return {
    ...base,
    running: true as const,
    databases: inv.databases.map(d => ({ name: d.name, owner: d.owner, sizeBytes: d.sizeBytes, droppable: !dropIssue('database', d.name, inv, pg.db) })),
    schemas: inv.schemas.map(s => ({ name: s.name, owner: s.owner, droppable: !dropIssue('schema', s.name, inv, pg.db) })),
    logins: loginsOf(inv, pg.db).map(l => ({
      ...l,
      targets: env.filter(e => e.ref === `${stack.slug}/${loginVar(l.name)}`).map(e => ({ ...e.stack, envName: e.name }))
    }))
  }
})
