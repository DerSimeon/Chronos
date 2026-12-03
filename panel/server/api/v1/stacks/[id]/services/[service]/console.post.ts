import * as z from 'zod'

// One line, no control characters: it is typed into the server's console.
const body = z.object({ command: z.string().min(1).max(1000).regex(/^[^\p{Cc}]+$/u, 'Single line, no control characters') })

/** Sends a console command to the service's stdin. Output shows up in the logs stream. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:console')
  const service = getServiceParam(event)
  const { command } = await readValidatedBody(event, body.parse)
  try {
    await useNode(stack.nodeId).sendInput(stack.slug, service, command)
  } catch (e) {
    await audit(event, { action: 'console.command', result: 'error', resourceType: 'stack', resourceId: stack.id, detail: { service, command, error: (e as Error).message } })
    throw createError({ statusCode: 409, statusMessage: (e as Error).message, data: { code: 'console_unavailable' } })
  }
  await audit(event, { action: 'console.command', resourceType: 'stack', resourceId: stack.id, detail: { service, command } })
  return { ok: true }
})
