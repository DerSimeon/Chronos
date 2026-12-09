import * as z from 'zod'

const body = z.object({ name: z.string().trim().min(1).max(64) })

/** Renames the stack's display name. The slug (compose project, folder, DNS alias) stays. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { name } = await readValidatedBody(event, body.parse)
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { name }, include: { vars: true, ports: true } })
  await audit(event, { action: 'stack.rename', resourceType: 'stack', resourceId: stack.id, detail: { from: stack.name, to: name } })
  return toStackDto(updated)
})
