/** Database names in a pg backup, for picking one to restore. null: only the off-site copy is left, names unknown until it is pulled. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:restore')
  const b = await loadBackup(event, stack.id)
  if (b.kind !== 'pg') throw createError({ statusCode: 400, statusMessage: 'Only pg backups hold databases', data: { code: 'unsupported' } })
  if (b.status !== 'ok') throw createError({ statusCode: 409, statusMessage: 'Backup is not complete', data: { code: 'not_ready' } })
  const node = useNode(stack.nodeId)
  if (!(await node.backups.exists(b.path))) return { databases: null }
  const names = await node.backups.pgDatabases(b.path)
  if (names) return { databases: names }
  const pg = await pgTarget(stack) // pre-M9 single-file dump: the main database only
  return { databases: pg ? [pg.db] : [] }
})
