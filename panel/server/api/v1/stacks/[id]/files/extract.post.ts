import * as z from 'zod'

const body = z.object({
  path: filePathSchema.min(1),
  /** Target folder in the same area; default: the archive's own folder ("extract here"). */
  dest: filePathSchema.optional(),
  area: z.enum(['volumes', 'staged']).default('volumes')
})

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KiB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MiB` : `${(n / 1024 ** 3).toFixed(2)} GiB`)

/** Unpacks a zip, tar or tar.gz as a job: 202 with the JobRun. Existing files are replaced. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { path, area, ...rest } = await readValidatedBody(event, body.parse)
  const dest = rest.dest ?? path.split('/').slice(0, -1).join('/')
  if (area === 'staged') assertStaging(stack)
  const files = useNode(stack.nodeId).files
  // Missing archive or a path outside the stack: answer now (404/403, audited by fileOp), not in the job log.
  const entry = await fileOp(event, stack.id, 'extract', [path, dest], () => files.stat(stack.slug, path, area))
  if (entry.type !== 'file') throw createError({ statusCode: 400, statusMessage: 'Not a file', data: { code: 'not_a_file' } })
  if (dest && (await fileOp(event, stack.id, 'extract', [path, dest], () => files.stat(stack.slug, dest, area))).type !== 'dir') {
    throw createError({ statusCode: 400, statusMessage: 'The target is not a folder', data: { code: 'not_a_directory' } })
  }
  const job = await startJob(event, stack.id, 'extract', async (log) => {
    log(`Extracting ${path} into ${dest || '/'}${area === 'staged' ? ' (staged)' : ''}\n`)
    const r = await files.extract(stack.slug, path, dest, area, log)
    log(`${r.files} files (${size(r.bytes)})${r.skipped ? `, ${r.skipped} skipped` : ''}\n`)
    return 0
  })
  await audit(event, { action: 'files.extract', resourceType: 'stack', resourceId: stack.id, detail: { path, dest, runId: job.id, ...(area === 'staged' && { area }) } })
  setResponseStatus(event, 202)
  return job
})
