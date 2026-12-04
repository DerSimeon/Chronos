import * as z from 'zod'
import type { Prisma } from '../../../../generated/prisma/client'

const body = z.object({
  cpus: z.number().min(0.05).max(1024).nullable(),
  memoryMb: z.number().int().min(16).max(16 * 1024 * 1024).nullable(),
  /** Omitted = keep the stored options. */
  options: resourceOptionsSchema.optional()
})

/** CPU/memory limits (null = unlimited) + options. Written to chronos.override.yml; applies on the next Up/Redeploy. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { cpus, memoryMb, options = optionsOf(stack) } = await readValidatedBody(event, body.parse)
  const problem = resourceProblem({ cpus, memoryMb }, options, stack.primaryService)
  if (problem) throw createError({ statusCode: 422, statusMessage: problem, data: { code: 'invalid_resources' } })
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { cpuLimit: cpus, memoryLimitMb: memoryMb, resourceOptions: options as Prisma.InputJsonObject }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, { action: 'stack.resources', resourceType: 'stack', resourceId: stack.id, detail: { cpus, memoryMb, options } })
  return toStackDto(updated)
})
