export default defineEventHandler(async (event) => {
  const p = await requirePrincipal(event)
  return { type: p.type, id: p.id, name: p.name, role: p.role, scopes: [...p.scopes], resourceIds: p.resourceIds }
})
