import * as z from 'zod'

const body = z.object({ name: roleNameSchema, description: z.string().trim().max(200).default(''), scopes: roleScopesSchema })

export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:users')
  const input = await readValidatedBody(event, body.parse)
  await assertCanGrant(event, p, input.scopes)
  const db = usePrisma()
  if (await db.role.findUnique({ where: { name: input.name } })) {
    throw createError({ statusCode: 409, statusMessage: 'Role exists', data: { code: 'conflict' } })
  }
  const r = await db.role.create({ data: input, include: { _count: { select: { users: true } } } })
  await audit(event, { action: 'role.create', resourceType: 'role', resourceId: r.name, detail: input })
  setResponseStatus(event, 201)
  return toRoleDto(r)
})
