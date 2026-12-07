import * as z from 'zod'
import type { Prisma } from '../../../../generated/prisma/client'

const body = z.object({ env: stackEnvSchema })

/** Custom plain env per service (replaces the whole map). Written to chronos.override.yml; applies on the next start. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { env: input } = await readValidatedBody(event, body.parse)
  const env = Object.fromEntries(Object.entries(input).filter(([, vars]) => Object.keys(vars).length))
  const secretNames = (await usePrisma().secretEnv.findMany({ where: { stackId: stack.id }, select: { name: true } })).map(e => e.name)
  const issues = envIssues(env, composeServices(stack.compose), secretNames, stack.primaryService)
  if (issues.length) throw createError({ statusCode: 422, statusMessage: issues[0]!.message, data: { code: 'invalid_env', issues } })
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { env: env as Prisma.InputJsonObject }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, { action: 'stack.env', resourceType: 'stack', resourceId: stack.id, detail: { names: Object.fromEntries(Object.entries(env).map(([s, v]) => [s, Object.keys(v)])) } })
  return toStackDto(updated)
})
