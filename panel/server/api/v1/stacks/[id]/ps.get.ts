interface PsRow {
  Name: string
  Service: string
  State: string
  Status: string
  Health: string
  Image: string
  Publishers: { URL: string, TargetPort: number, PublishedPort: number, Protocol: string }[] | null
}

/** Containers of the project (all states). */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:read')
  const r = await useNode(stack.nodeId).compose(composeProject(stack), ['ps', '--all', '--format', 'json'])
  if (r.exitCode !== 0) throw createError({ statusCode: 502, statusMessage: 'docker compose ps failed', data: { code: 'compose_failed', output: r.output } })
  // Compose prints either a JSON array or one JSON object per line, depending on version.
  const text = r.output.trim()
  const rows: PsRow[] = !text ? [] : text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))
  return rows.map(c => ({
    name: c.Name,
    service: c.Service,
    state: c.State,
    status: c.Status,
    health: c.Health || null,
    image: c.Image,
    ports: (c.Publishers ?? []).filter(p => p.PublishedPort).map(p => ({ host: p.URL, published: p.PublishedPort, target: p.TargetPort, protocol: p.Protocol }))
  }))
})
