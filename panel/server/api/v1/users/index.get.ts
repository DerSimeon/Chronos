export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:users')
  const users = await usePrisma().user.findMany({ include: userInclude, orderBy: { createdAt: 'asc' } })
  return users.map(toUserDto)
})
