import * as z from 'zod'

const query = z.object({ path: filePathSchema.default(''), area: z.enum(['volumes', 'staged']).default('volumes') })

/** A folder as a tar.gz attachment (path "" = everything). */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:read')
  return sendFolder(event, stack, await getValidatedQuery(event, query.parse))
})
