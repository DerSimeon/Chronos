import * as z from 'zod'

const query = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.bigint().optional(),
  actor: z.string().optional(),
  action: z.string().optional(),
  result: z.enum(['ok', 'denied', 'error']).optional()
})

/** Newest first; page with ?before=<id of last row>. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:audit')
  const q = await getValidatedQuery(event, query.parse)
  const rows = await usePrisma().auditEvent.findMany({
    where: {
      id: q.before ? { lt: q.before } : undefined,
      actorName: q.actor ? { contains: q.actor, mode: 'insensitive' } : undefined,
      action: q.action ? { startsWith: q.action } : undefined,
      result: q.result
    },
    orderBy: { id: 'desc' },
    take: q.limit
  })
  return rows.map(r => ({ ...r, id: r.id.toString() }))
})
