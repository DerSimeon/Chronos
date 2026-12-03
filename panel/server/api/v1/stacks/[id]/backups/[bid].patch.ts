import * as z from 'zod'

const body = z.object({ pinned: z.boolean() })

/** Pin: retention never removes it. Unpinning makes it deletable again, so it needs backup:delete. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'backup:delete')
  const b = await loadBackup(event, stack.id)
  const { pinned } = await readValidatedBody(event, body.parse)
  const updated = await usePrisma().backup.update({ where: { id: b.id }, data: { pinned } })
  await audit(event, { action: pinned ? 'backup.pin' : 'backup.unpin', resourceType: 'stack', resourceId: stack.id, detail: { backupId: b.id } })
  return updated
})
