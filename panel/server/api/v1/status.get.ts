/**
 * Containers of every visible stack, keyed by stack id (one Docker call; drives the strip board and the
 * system bar). Stacks without containers map to [].
 */
export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'stack:read')
  const stacks = await usePrisma().stack.findMany({
    where: p.resourceIds.length ? { id: { in: p.resourceIds } } : undefined,
    select: { id: true, slug: true }
  })
  const all = await useNode().projectContainers()
  return Object.fromEntries(stacks.map(s => [s.id, all.filter(c => c.project === `chr-${s.slug}`).map(({ project: _, ...c }) => c)]))
})
