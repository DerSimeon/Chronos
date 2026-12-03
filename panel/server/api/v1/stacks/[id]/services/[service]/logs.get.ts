import * as z from 'zod'

const query = z.object({
  tail: z.coerce.number().int().min(0).max(5000).default(200),
  follow: z.enum(['true', 'false']).default('true')
})

/** Server-sent events: one `data:` message per log line. Ends when the client disconnects or the service exits. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  const service = getServiceParam(event)
  const { tail, follow } = await getValidatedQuery(event, query.parse)

  const stream = createEventStream(event)
  const stop = useNode(stack.nodeId).composeLogs(
    composeProject(stack), service, { tail, follow: follow === 'true' },
    line => void stream.push(line),
    () => void stream.close()
  )
  stream.onClosed(() => stop())
  return stream.send()
})
