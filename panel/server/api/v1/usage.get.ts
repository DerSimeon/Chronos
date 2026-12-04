/** CPU % (100 = one core) and memory bytes per visible stack, last 10 minutes at 15 s steps. Stacks without data are left out. */
export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'stack:read')
  const stacks = await usePrisma().stack.findMany({
    where: p.resourceIds.length ? { id: { in: p.resourceIds } } : undefined,
    select: { id: true, slug: true }
  })
  return Object.fromEntries(stacks.flatMap((s) => {
    const h = stackUsage.get(`chr-${s.slug}`)
    return h ? [[s.id, h]] : []
  }))
})
