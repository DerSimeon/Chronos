import * as z from 'zod'

const body = z.object({ description: z.string().max(500).optional(), disabled: z.boolean().optional() })

export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:tokens')
  const id = getRouterParam(event, 'id')!
  const input = await readValidatedBody(event, body.parse)
  const sa = await usePrisma().serviceAccount.update({
    where: { id },
    data: {
      description: input.description,
      disabledAt: input.disabled === undefined ? undefined : input.disabled ? new Date() : null
    }
  }).catch(() => null)
  if (!sa) throw createError({ statusCode: 404, statusMessage: 'Service account not found', data: { code: 'not_found' } })
  await audit(event, { action: 'service_account.update', resourceType: 'service_account', resourceId: id, detail: input })
  return sa
})
