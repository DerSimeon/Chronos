/** Server-sent events: an empty `change` message after every successful write in the panel (see utils/changes.ts). */
export default defineEventHandler(async (event) => {
  await requireSessionUser(event)
  const stream = createEventStream(event)
  const off = subscribeChanges(() => void stream.push({ event: 'change', data: '1' }))
  // Keeps idle connections open through proxies that drop silent streams.
  const ping = setInterval(() => void stream.push({ event: 'ping', data: '1' }), 25_000)
  stream.onClosed(() => {
    off()
    clearInterval(ping)
  })
  return stream.send()
})
