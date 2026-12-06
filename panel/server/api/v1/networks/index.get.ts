/** Shared networks with the stacks on them (only stacks the caller can see). */
export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'network:read')
  const db = usePrisma()
  const [networks, stacks] = await Promise.all([
    db.network.findMany({ orderBy: { name: 'asc' } }),
    db.stack.findMany({
      where: { networks: { isEmpty: false }, ...(p.resourceIds.length ? { id: { in: p.resourceIds } } : {}) },
      select: { id: true, slug: true, name: true, primaryService: true, networks: true },
      orderBy: { name: 'asc' }
    })
  ])
  return networks.map(n => ({
    name: n.name, dockerName: dockerNetwork(n.name), createdAt: n.createdAt,
    stacks: stacks.filter(s => s.networks.includes(n.name)).map(s => ({ id: s.id, slug: s.slug, name: s.name, primaryService: s.primaryService }))
  }))
})
