import * as z from 'zod'

const body = z.object({
  cpus: z.number().min(0.05).max(1024).nullable(),
  memoryMb: z.number().int().min(16).max(16 * 1024 * 1024).nullable()
})

/** CPU/memory limits (null = unlimited). Written to chronos.override.yml; applies on the next Up/Redeploy. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { cpus, memoryMb } = await readValidatedBody(event, body.parse)
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { cpuLimit: cpus, memoryLimitMb: memoryMb }, include: { vars: true, ports: true } })
  await useNode(stack.nodeId).writeCompose(stack.slug, stack.compose, stackOverride(updated))
  await audit(event, { action: 'stack.resources', resourceType: 'stack', resourceId: stack.id, detail: { cpus, memoryMb } })
  return toStackDto(updated)
})
