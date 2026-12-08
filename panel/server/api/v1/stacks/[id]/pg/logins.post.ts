import * as z from 'zod'

const body = z.object({
  name: z.string().max(200), // the 63-char limit is pgNameIssue's (422 with the reason)
  mode: z.enum(['schema', 'database', 'schemas']).default('schema'),
  /** database mode: take over the existing (superuser-owned) database of the same name. */
  adopt: z.boolean().default(false),
  /** schemas mode: an existing database of the stack, and the new schemas the login owns there. */
  database: z.string().max(63).optional(),
  schemas: z.array(z.string().max(200)).min(1).max(8).optional(),
  password: pgPasswordSchema.optional(),
  targetStackId: z.uuid().optional(),
  envName: z.string().min(1).max(128).default('DATABASE_URL'),
  /** Also the password alone as this secret env (for apps that can't read a URL). */
  passwordEnvName: z.string().min(1).max(128).optional()
}).refine(b => b.mode !== 'schemas' || (b.database && b.schemas), { message: 'schemas mode needs database and schemas', path: ['schemas'] })
  .refine(b => !b.adopt || b.mode === 'database', { message: 'adopt is for database mode', path: ['adopt'] })

const unprocessable = (path: string, message: string) => createError({ statusCode: 422, statusMessage: message, data: { code: 'invalid_name', issues: [{ path, message }] } })

/**
 * Creates a login role with its own schema (in the stack's database), its own database (new, or taken over from the
 * superuser with adopt), or new schemas in an existing database (marked with a role comment). The password is hashed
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
  const databases = inv.databases.map(d => d.name).filter(d => !(input.adopt && d === input.name))
  const issue = pgNameIssue(input.name, [pg.user, ...inv.roles.map(r => r.name), ...databases, ...inv.schemas.map(s => s.name), ...(input.schemas ?? [])])
  if (issue) throw unprocessable('name', `${input.name}: ${issue}`)
  if (input.adopt) {
    const why = adoptIssue(input.name, inv, pg.db, pg.user)
    if (why) throw unprocessable('name', why)
    // ALTER DATABASE moves only the database: existing tables would stay the superuser's, unusable to the login.
    if (Number((await pgRun(stack, pg, userObjectsSql, input.name)).trim()) > 0) {
      throw unprocessable('name', `${input.name} already holds tables; only an empty database can be taken over`)
    }
  }
  const schemas = input.mode === 'schemas' ? [...new Set(input.schemas!)] : []
  if (input.mode === 'schemas') {
    const db = inv.databases.find(d => d.name === input.database)
    if (!db || !db.connectable || db.name === 'postgres') throw unprocessable('database', `${input.database}: not a database of this stack`)
    const there = db.name === pg.db ? inv : inventorySchema.parse(JSON.parse(await pgRun(stack, pg, inventorySql, db.name)))
    for (const s of schemas) {
      const why = pgNameIssue(s, there.schemas.map(x => x.name))
      if (why) throw unprocessable('schemas', `${s}: ${why}`)
    }
  }
  const target = input.targetStackId ? await handoffTarget(event, stack, input.targetStackId, input.envName, input.passwordEnvName) : null

  const password = input.password ?? generatePgPassword()
  const verifier = scramVerifier(password)
  const database = input.mode === 'schema' ? pg.db : input.mode === 'schemas' ? input.database! : input.name
  if (input.mode === 'schema') {
    await pgRun(stack, pg, createSchemaLoginSql(input.name, verifier))
  } else if (input.mode === 'schemas') {
    await pgRun(stack, pg, createSchemasLoginSql(input.name, verifier, database, schemas), database)
  } else if (input.adopt) {
    await pgRun(stack, pg, adoptDatabaseSql(input.name, verifier)).catch(async (e) => {
      await pgRun(stack, pg, rollbackAdoptSql(input.name, pg.user)).catch(() => {})
      throw e
    })
  } else {
    await pgRun(stack, pg, createRoleSql(input.name, verifier))
    await pgRun(stack, pg, createDatabaseSql(input.name)).catch(async (e) => {
      await pgRun(stack, pg, dropRoleSql(input.name)).catch(() => {})
      throw e
    })
  }
  await audit(event, { action: 'pg.login.create', resourceType: 'stack', resourceId: stack.id, detail: { name: input.name, mode: input.mode, database, adopt: input.adopt, schemas, target: target?.slug ?? null, envName: target ? input.envName : null, passwordEnvName: target ? input.passwordEnvName ?? null : null } })
  const redeploy = target
    ? await handOff(event, stack, pg, target, { name: input.name, password, database, envName: input.envName, passwordEnvName: input.passwordEnvName }).catch(async (e) => {
        // Nobody knows the password (it isn't returned with a target): don't leave an unusable login behind.
        await undoHandOff(stack, input.name)
        const undo = input.mode === 'schemas'
          ? pgRun(stack, pg, `${dropOwnedSql(input.name)}\n${dropRoleSql(input.name)}`, database)
          : input.adopt ? pgRun(stack, pg, rollbackAdoptSql(input.name, pg.user)) : pgRun(stack, pg, rollbackLoginSql(input.name, input.mode as 'schema' | 'database'))
        await undo.catch(() => {})
        await audit(event, { action: 'pg.login.delete', resourceType: 'stack', resourceId: stack.id, detail: { name: input.name, reason: 'hand-off failed' } })
        throw e
      })
    : []
  return { name: input.name, mode: input.mode, database, ...(target ? {} : { password }), redeploy }
})
