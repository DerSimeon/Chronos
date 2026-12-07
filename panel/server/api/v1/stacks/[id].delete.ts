/** Stops and removes the project's containers, then the stack. `?purge=true` also deletes volumes and the stack directory. */
export default defineEventHandler(async (event) => {
  const stack = await loadStack(event, 'stack:delete')
  const purge = getQuery(event).purge === 'true'
  const node = useNode(stack.nodeId)
  // compose needs the file; it may be missing if the stack directory was lost.
  await node.writeCompose(stack.slug, stack.compose, stackOverride(stack))
  const down = await node.compose(composeProject(stack), ['down', '--remove-orphans', ...(purge ? ['--volumes'] : [])])
  if (down.exitCode !== 0) {
    throw createError({ statusCode: 502, statusMessage: 'docker compose down failed', data: { code: 'compose_failed', output: down.output } })
  }
  await node.secrets.clear(stack.slug)
  // Always, also without purge: a new stack with this slug must not apply the old staged files.
  await node.staged.clear(stack.slug)
  if (purge) await node.removeStackDir(stack.slug)
  await usePrisma().stack.delete({ where: { id: stack.id } })
  await audit(event, { action: 'stack.delete', resourceType: 'stack', resourceId: stack.id, detail: { slug: stack.slug, purge } })
  setResponseStatus(event, 204)
})
