/**
 * The RAM dir is empty after a host reboot or a panel restart (tmpfs volume). Refill it for every stack with
 * secret files, then start containers whose start failed because a mount source was missing.
 * Runs in the background: boot must not wait for Docker.
 */
export default defineNitroPlugin(() => {
  void refill().catch(e => console.error(`[chronos] Secret files: ${(e as Error).message}`))
})

async function refill() {
  const stacks = await usePrisma().stack.findMany({ where: { secretFiles: { some: {} } }, include: { vars: true } })
  if (!stacks.length) return
  const containers = await useNode().projectContainers()
  for (const stack of stacks) {
    const mine = containers.filter(c => c.project === `chr-${stack.slug}`)
    if (!mine.length) continue // never started (or down): the next Up renders
    try {
      await prepareBinds(stack)
      await renderSecretFiles(stack)
    } catch (e) {
      console.error(`[chronos] Secret files of ${stack.slug}: ${(e as Error).message}`)
      continue
    }
    // ponytail: Docker reports a failed start as exit 126/127/128 (127 for a missing bind source). A process that
    // itself exited with one of these gets one extra start here; read State.Error via inspect if that ever matters.
    const failed = mine.filter(c => c.state === 'exited' && /^Exited \(12[678]\)/.test(c.status)).map(c => c.service)
    if (!failed.length) continue
    const r = await useNode(stack.nodeId).compose(composeProject(stack), ['start', ...failed])
    console.info(`[chronos] Secret files of ${stack.slug}: restarted ${failed.join(', ')} (exit ${r.exitCode})`)
    await audit(null, { action: 'stack.secret.refill', actor: { type: 'system' }, resourceType: 'stack', resourceId: stack.id, detail: { services: failed, exitCode: r.exitCode } })
  }
}
