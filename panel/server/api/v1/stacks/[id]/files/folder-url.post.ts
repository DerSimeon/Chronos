import * as z from 'zod'

const body = z.object({ path: filePathSchema.default(''), area: z.enum(['volumes', 'staged']).default('volumes') })

/**
 * One-time link to a folder as a plain tar.gz (create_folder_download_url). Only for API tokens and agents: the
 * download re-checks every right with the same token. In the panel, download the folder directly.
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:read')
  const { path, area } = await readValidatedBody(event, body.parse)
  if (area === 'staged') assertStaging(stack)
  const bearer = getHeader(event, 'authorization')
  if (!bearer?.startsWith('Bearer ')) throw createError({ statusCode: 400, statusMessage: 'Download links are for API tokens and agents; download the folder in the panel instead', data: { code: 'token_required' } })
  // A missing folder or a file answers now, not when the link is used.
  await fileOp(event, stack.id, 'folder_url', [path], () => useNode(stack.nodeId).files.list(stack.slug, path, area))
  const { token, expiresAt } = issueDownload({ stackId: stack.id, folder: { path, area }, bearer })
  await audit(event, { action: 'files.download_url', resourceType: 'stack', resourceId: stack.id, detail: { path, ...(area === 'staged' ? { area } : {}) } })
  return { url: `${publicUrl()}/downloads/${token}`, expiresAt, encrypted: false, filename: folderFilename(stack.slug, path) }
})
