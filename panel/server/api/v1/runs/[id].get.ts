import * as z from 'zod'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  const run = z.uuid().safeParse(id).success ? await usePrisma().jobRun.findUnique({ where: { id } }) : null
  // Same answer for "missing" and "not yours", checked against the run's stack.
  await requireScope(event, 'stack:read', run?.stackId ?? undefined)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run not found', data: { code: 'not_found' } })
  return run
})
