import * as z from 'zod'

const body = z.object({ name: z.string().regex(NETWORK_NAME, 'Lowercase letters, digits and - only') })

export default defineEventHandler(async (event) => {
  await requireScope(event, 'network:write')
  const { name } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  if (await db.network.findUnique({ where: { name } })) {
    throw createError({ statusCode: 409, statusMessage: `Network "${name}" exists`, data: { code: 'conflict' } })
  }
  await useNode().networks.ensure(dockerNetwork(name))
  const network = await db.network.create({ data: { name } })
  await audit(event, { action: 'network.create', resourceType: 'network', resourceId: name, detail: { dockerName: dockerNetwork(name) } })
  setResponseStatus(event, 201)
  return { name: network.name, dockerName: dockerNetwork(name), createdAt: network.createdAt, stacks: [] }
})
