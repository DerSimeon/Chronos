/** Server-sent events: one JSON ContainerStats sample per message, about once a second. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  const service = getServiceParam(event)
  const stream = createEventStream(event)
  const stop = useNode(stack.nodeId).streamStats(
    stack.slug, service,
    s => void stream.push(JSON.stringify(s)),
    () => void stream.close()
  )
  stream.onClosed(() => stop())
  return stream.send()
})
