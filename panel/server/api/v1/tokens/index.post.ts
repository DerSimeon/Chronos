export default defineEventHandler(async (event) => {
  const p = await requireSessionUser(event)
  const input = await readValidatedBody(event, createTokenSchema.parse)
  const { token, record } = await createApiToken(input, { userId: p.userId! }, [...p.scopes])
  await audit(event, {
    action: 'token.create', resourceType: 'api_token', resourceId: record.id,
    detail: { owner: p.name, name: record.name, scopes: record.scopes, resourceIds: record.resourceIds }
  })
  setResponseStatus(event, 201)
  return { token, ...record }
})
