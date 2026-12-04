import * as z from 'zod'

const body = z.object({ files: secretFilesSchema })

/**
 * Files under volumes/ whose ${secret:...} references are filled in on start. stack:secrets: listing a file
 * is what puts shared values into this stack's containers. Changed mounts apply on the next Up (Restart keeps the old container).
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:secrets')
  const { files } = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  await db.$transaction([
    db.secretFile.deleteMany({ where: { stackId: stack.id } }),
    db.secretFile.createMany({ data: files.map(f => ({ stackId: stack.id, path: f.path, writable: f.writable })) })
  ])
  await audit(event, { action: 'stack.secret.files', resourceType: 'stack', resourceId: stack.id, detail: { files } })
  return { files }
})
