import * as z from 'zod'

const body = z.object({ protocol: z.enum(['tcp', 'udp']), purpose: z.string().trim().max(64) })

/** Renames what an extra port is for. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const port = await getValidatedRouterParams(event, z.object({ port: z.coerce.number().int().min(1).max(65535) }).parse)
  const { protocol, purpose } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  const r = await db.portAllocation.updateMany({ where: { stackId: stack.id, kind: 'extra', port: port.port, protocol }, data: { purpose } })
  if (!r.count) throw createError({ statusCode: 404, statusMessage: 'No such extra port', data: { code: 'not_found' } })
  await audit(event, { action: 'stack.port.update', resourceType: 'stack', resourceId: stack.id, detail: { port: port.port, protocol, purpose } })
  return toStackDto(await db.stack.findUniqueOrThrow({ where: { id: stack.id }, include: { vars: true, ports: true } }))
})
