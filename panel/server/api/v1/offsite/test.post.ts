/** Connects to the repository and creates it when it doesn't exist yet. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:offsite')
  const repo = await offsiteRepo()
  if (!repo) throw createError({ statusCode: 409, statusMessage: 'No off-site repository is set up', data: { code: 'offsite_missing' } })
  let state: 'exists' | 'created'
  try {
    state = await useNode('local').offsite.init(repo, () => {})
  } catch (e) {
    await audit(event, { action: 'offsite.test', result: 'error', detail: { error: (e as Error).message } })
    throw createError({ statusCode: 502, statusMessage: `Repository check failed: ${(e as Error).message}`, data: { code: 'offsite_failed' } })
  }
  await audit(event, { action: 'offsite.test', detail: { state } })
  return { ok: true, state }
})
