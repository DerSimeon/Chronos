import * as z from 'zod'

const body = z.object({
  name: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/, 'Letters, digits, . _ - only'),
  description: z.string().max(500).default('')
})

export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:tokens')
  const input = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  if (await db.serviceAccount.findUnique({ where: { name: input.name } })) {
    throw createError({ statusCode: 409, statusMessage: 'Name taken', data: { code: 'conflict' } })
  }
  const sa = await db.serviceAccount.create({ data: { ...input, createdById: p.userId } })
  await audit(event, { action: 'service_account.create', resourceType: 'service_account', resourceId: sa.id, detail: { name: sa.name } })
  setResponseStatus(event, 201)
  return sa
})
