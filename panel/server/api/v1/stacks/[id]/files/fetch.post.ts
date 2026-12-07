import * as z from 'zod'

const body = z.object({
  url: z.string().min(1).max(4096),
  /** Target file (created or replaced; missing folders are created). */
  path: filePathSchema.min(1),
  area: z.enum(['volumes', 'staged']).default('volumes')
})
const MAX_BYTES = 2 * 1024 ** 3 // same cap as uploads

const size = (n: number) => (n < 1024 ** 2 ? `${n} B` : `${(n / 1024 ** 2).toFixed(1)} MiB`)

/**
 * Downloads an https URL into the stack's files as a job (202 + JobRun): for files larger than the panel's proxy
 * accepts as an upload, and for agents. Only public addresses (checked per redirect, pinned per connection).
 */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'server:files:write')
  const { url: raw, path, area } = await readValidatedBody(event, body.parse)
  if (area === 'staged') assertStaging(stack)
  const url = checkDownloadUrl(raw)
  const job = await startJob(event, stack.id, 'fetch', async (log) => {
    log(`Downloading ${shownUrl(url)} to ${path}${area === 'staged' ? ' (staged)' : ''}\n`)
    const dl = await openDownload(raw)
    if (dl.url.toString() !== url.toString()) log(`Redirected to ${shownUrl(dl.url)}\n`)
    if (dl.size !== null && dl.size > MAX_BYTES) throw new Error(`The file is ${size(dl.size)}, more than the ${size(MAX_BYTES)} limit`)
    const bytes = await fileOp(event, stack.id, 'fetch', [path], () => useNode(stack.nodeId).files.write(stack.slug, path, dl.stream, MAX_BYTES, area))
    log(`Saved ${size(bytes)}\n`)
    return 0
  })
  await audit(event, { action: 'files.fetch', resourceType: 'stack', resourceId: stack.id, detail: { url: shownUrl(url), path, runId: job.id, ...(area === 'staged' && { area }) } })
  setResponseStatus(event, 202)
  return job
})
