import type { H3Event } from 'h3'
import type { PgInventory } from './pg-sql'

/** Database management (M9) on stacks whose template sets `backup.pg`. Pure rules live in pg-sql.ts. */

export type PgStack = Awaited<ReturnType<typeof loadStack>>
export type PgTarget = NonNullable<Awaited<ReturnType<typeof pgTarget>>>

/** The stack's database target, or 409 when its template has none. */
export async function requirePgTarget(stack: PgStack): Promise<PgTarget> {
  const pg = await pgTarget(stack)
  if (!pg) throw createError({ statusCode: 409, statusMessage: 'This stack has no Postgres database', data: { code: 'no_database' } })
  return pg
}

/** Runs a psql script in the stack's database service; a stopped service is 409, a failed statement 422 with psql's (scrubbed) message. */
export async function pgRun(stack: PgStack, pg: PgTarget, script: string, db = pg.db) {
  try {
    return await useNode(stack.nodeId).pg.exec(stack.slug, pg.service, pg.user, db, script)
  } catch (e) {
    const msg = (e as Error).message
    if (/is not running/.test(msg)) throw createError({ statusCode: 409, statusMessage: 'Start the stack first', data: { code: 'stack_not_running' } })
    throw createError({ statusCode: 422, statusMessage: (msg.split('\n').find(l => /ERROR|FATAL/.test(l)) ?? msg).slice(0, 300), data: { code: 'pg_failed' } })
  }
}

export async function pgInventory(stack: PgStack, pg: PgTarget): Promise<PgInventory> {
  return inventorySchema.parse(JSON.parse(await pgRun(stack, pg, inventorySql)))
}

/**
 * Checks for handing a login's URL to `targetId` (nothing is written yet): it puts a secret into that stack and
 * joins both to a network, so it needs stack:secrets on both stacks, stack:edit on the target and network:write.
 */
export async function handoffTarget(event: H3Event, stack: PgStack, targetId: string, envName: string, passwordEnvName?: string) {
  await requireScope(event, 'stack:secrets', stack.id)
  await requireScope(event, 'stack:edit', targetId)
  await requireScope(event, 'stack:secrets', targetId)
  await requireScope(event, 'network:write')
  if (targetId === stack.id) throw createError({ statusCode: 422, statusMessage: 'Pick another stack', data: { code: 'invalid_target' } })
  const db = usePrisma()
  const target = await db.stack.findUnique({ where: { id: targetId }, include: { vars: true, ports: true } })
  if (!target) throw createError({ statusCode: 404, statusMessage: 'Stack not found', data: { code: 'not_found' } })
  if (target.nodeId !== stack.nodeId) throw createError({ statusCode: 422, statusMessage: 'The stacks are on different nodes', data: { code: 'invalid_target' } })
  if (!target.primaryService) throw createError({ statusCode: 409, statusMessage: 'Secret env needs a primary service', data: { code: 'no_primary' } })
  const custom = envOf(target)[target.primaryService] ?? {}
  if (passwordEnvName === envName) throw createError({ statusCode: 422, statusMessage: `${envName}: Used twice`, data: { code: 'invalid_env' } })
  for (const name of passwordEnvName ? [envName, passwordEnvName] : [envName]) {
    const issue = secretEnvNameIssue(name, target.vars.map(v => v.key)) ?? (Object.hasOwn(custom, name) ? 'Already set as custom env' : null)
    if (issue) throw createError({ statusCode: 422, statusMessage: `${name}: ${issue}`, data: { code: 'invalid_env' } })
    if (await db.secretEnv.findUnique({ where: { stackId_name: { stackId: target.id, name } } })) {
      throw createError({ statusCode: 409, statusMessage: `${target.name} already has secret env ${name}`, data: { code: 'env_taken' } })
    }
  }
  return target
}

/**
 * Stores the URL as the database stack's CHRONOS_DB_<NAME>_URL secret, shares it with the target, sets it as the
 * target's secret env (with passwordEnvName also the password alone, `<ref>#password`) and puts both on their pair
 * network. Returns the slugs that need a redeploy.
 */
export async function handOff(event: H3Event, stack: PgStack, pg: PgTarget, target: Awaited<ReturnType<typeof handoffTarget>>, o: { name: string, password: string, database: string, envName: string, passwordEnvName?: string }) {
  const db = usePrisma()
  const node = useNode(stack.nodeId)
  const key = loginVar(o.name)
  const ref = `${stack.slug}/${key}`
  const env = [{ name: o.envName, ref }, ...(o.passwordEnvName ? [{ name: o.passwordEnvName, ref: `${ref}#password` }] : [])]
  const url = connectionUrl({ user: o.name, password: o.password, host: `${stack.slug}-${pg.service}`, database: o.database })
  const net = pairNetwork(stack.id, target.id)
  await db.$transaction([
    // A role dropped outside the panel can leave these behind: replace them.
    db.secretEnv.deleteMany({ where: { ref: { in: loginRefs(ref) } } }),
    db.secretShare.deleteMany({ where: { ownerStackId: stack.id, key } }),
    db.stackVar.deleteMany({ where: { stackId: stack.id, key } }),
    db.stackVar.create({ data: { stackId: stack.id, key, value: seal(url), secret: true } }),
    db.secretShare.create({ data: { ownerStackId: stack.id, key, targetStackId: target.id } }),
    db.secretEnv.createMany({ data: env.map(e => ({ stackId: target.id, ...e })) })
  ])
  await audit(event, { action: 'stack.secret.share', resourceType: 'stack', resourceId: stack.id, detail: { key, stackIds: [target.id] } })
  for (const added of env) await audit(event, { action: 'stack.secret.env', resourceType: 'stack', resourceId: target.id, detail: { added } })

  await node.networks.ensure(dockerNetwork(net))
  if ((await db.network.createMany({ data: [{ name: net, nodeId: stack.nodeId }], skipDuplicates: true })).count) {
    await audit(event, { action: 'network.create', resourceType: 'network', resourceId: net, detail: { dockerName: dockerNetwork(net) } })
  }
  const redeploy: string[] = []
  for (const s of [stack, target]) {
    // Fresh read: another hand-off from the same stack may have added its network since this request loaded it.
    // ponytail: still read-then-write; two hand-offs in the same instant can drop one network (redo that hand-off).
    const current = (await db.stack.findUniqueOrThrow({ where: { id: s.id }, select: { networks: true } })).networks
    if (current.includes(net)) continue
    const networks = [...current, net].sort()
    const updated = await db.stack.update({ where: { id: s.id }, data: { networks }, include: { vars: true, ports: true } })
    await node.writeCompose(s.slug, s.compose, stackOverride(updated))
    await audit(event, { action: 'stack.networks.update', resourceType: 'stack', resourceId: s.id, detail: { networks, added: [net], removed: [] } })
    redeploy.push(s.slug)
  }
  return redeploy
}

/** Secret env refs that use a login's URL var `ref`: the URL and its password. */
export const loginRefs = (ref: string) => [ref, `${ref}#password`]

/** Removes what handOff wrote for a login: its URL var, the share, secret env using it. */
export async function undoHandOff(stack: { id: string, slug: string }, name: string) {
  const db = usePrisma()
  const key = loginVar(name)
  await db.$transaction([
    db.secretEnv.deleteMany({ where: { ref: { in: loginRefs(`${stack.slug}/${key}`) } } }),
    db.secretShare.deleteMany({ where: { ownerStackId: stack.id, key } }),
    db.stackVar.deleteMany({ where: { stackId: stack.id, key } })
  ])
}
