import * as z from 'zod'

const body = z.object({ enabled: z.boolean() })

/** Staged deploys on/off. Turning off is refused while files are still staged. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:edit')
  const { enabled } = await readValidatedBody(event, body.parse)
  if (!enabled) {
    const plan = await useNode(stack.nodeId).staged.check(stack.slug)
    if (plan.replace.length || plan.remove.length || plan.conflicts.length) throw createError({ statusCode: 409, statusMessage: 'Files are still staged; deploy or discard them first', data: { code: 'staged_files' } })
  }
  const updated = await usePrisma().stack.update({ where: { id: stack.id }, data: { staging: enabled }, include: { vars: true, ports: true } })
  await audit(event, { action: 'stack.staging', resourceType: 'stack', resourceId: stack.id, detail: { enabled } })
  return toStackDto(updated)
})
