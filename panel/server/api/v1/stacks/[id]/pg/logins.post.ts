import * as z from 'zod'

const body = z.object({
  name: z.string().max(200), // the 63-char limit is pgNameIssue's (422 with the reason)
  mode: z.enum(['schema', 'database']).default('schema'),
  password: pgPasswordSchema.optional(),
  targetStackId: z.uuid().optional(),
  envName: z.string().min(1).max(128).default('DATABASE_URL')
})

/**
 * Creates a login role with its own schema (in the stack's database) or its own database. The password is hashed
 * here (SCRAM), so Postgres never sees it. With a target stack the connection URL goes there as secret env and
 * the password is not returned; agents (MCP) must name a target.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  await requireScope(event, 'database:write', stack.id)
  const input = await readValidatedBody(event, body.parse)
  if (isMcpInternal(event) && !input.targetStackId) {
    throw createError({ statusCode: 422, statusMessage: 'Agents must hand the login to a stack (targetStackId)', data: { code: 'target_required' } })
  }
  const pg = await requirePgTarget(stack)
  const inv = await pgInventory(stack, pg)
  const issue = pgNameIssue(input.name, [pg.user, ...inv.roles.map(r => r.name), ...inv.databases.map(d => d.name), ...inv.schemas.map(s => s.name)])
  if (issue) throw createError({ statusCode: 422, statusMessage: `${input.name}: ${issue}`, data: { code: 'invalid_name', issues: [{ path: 'name', message: issue }] } })
  const target = input.targetStackId ? await handoffTarget(event, stack, input.targetStackId, input.envName) : null

  const password = input.password ?? generatePgPassword()
  const verifier = scramVerifier(password)
  if (input.mode === 'schema') {
    await pgRun(stack, pg, createSchemaLoginSql(input.name, verifier))
  } else {
    await pgRun(stack, pg, createRoleSql(input.name, verifier))
    await pgRun(stack, pg, createDatabaseSql(input.name)).catch(async (e) => {
      await pgRun(stack, pg, dropRoleSql(input.name)).catch(() => {})
      throw e
    })
  }
  const database = input.mode === 'schema' ? pg.db : input.name
  await audit(event, { action: 'pg.login.create', resourceType: 'stack', resourceId: stack.id, detail: { name: input.name, mode: input.mode, database, target: target?.slug ?? null, envName: target ? input.envName : null } })
  const redeploy = target
    ? await handOff(event, stack, pg, target, { name: input.name, password, database, envName: input.envName }).catch(async (e) => {
        // Nobody knows the password (it isn't returned with a target): don't leave an unusable login behind.
        await undoHandOff(stack, input.name)
        await pgRun(stack, pg, rollbackLoginSql(input.name, input.mode)).catch(() => {})
        await audit(event, { action: 'pg.login.delete', resourceType: 'stack', resourceId: stack.id, detail: { name: input.name, reason: 'hand-off failed' } })
        throw e
      })
    : []
  return { name: input.name, mode: input.mode, database, ...(target ? {} : { password }), redeploy }
})
