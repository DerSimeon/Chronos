export const userSelect = { id: true, username: true, role: true, disabledAt: true, createdAt: true } as const

/** Keeps at least one enabled admin, so the panel can't lock itself out. */
export async function assertNotLastAdmin(userId: string) {
  const others = await usePrisma().user.count({ where: { role: 'admin', disabledAt: null, id: { not: userId } } })
  if (others === 0) throw createError({ statusCode: 409, statusMessage: 'Cannot remove the last admin', data: { code: 'last_admin' } })
}
