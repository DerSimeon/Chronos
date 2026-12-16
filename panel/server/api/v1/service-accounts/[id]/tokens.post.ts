export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:tokens')
  const serviceAccountId = getRouterParam(event, 'id')!
  const input = await readValidatedBody(event, createTokenSchema.parse)
  const sa = await usePrisma().serviceAccount.findUnique({ where: { id: serviceAccountId } })
  if (!sa) throw createError({ statusCode: 404, statusMessage: 'Service account not found', data: { code: 'not_found' } })

  // Never hand out more than the creator holds: scopes, and stacks (a service account token has no user to cap it).
  await assertCanGrantStacks(event, p, input.resourceIds)
  const { token, record } = await createApiToken(input, { serviceAccountId }, [...p.scopes])
  await audit(event, {
    action: 'token.create', resourceType: 'api_token', resourceId: record.id,
    detail: { owner: `sa:${sa.name}`, name: record.name, scopes: record.scopes, resourceIds: record.resourceIds }
  })
  setResponseStatus(event, 201)
  return { token, ...record }
})
