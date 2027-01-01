import type { ResticRepo } from '../node/driver'

/** The off-site repository with secrets unsealed, or null when none is set up. */
export async function offsiteRepo(): Promise<ResticRepo | null> {
  const r = await usePrisma().offsiteRepo.findUnique({ where: { id: 'default' } })
  return r ? { repository: r.repository, accessKeyId: r.accessKeyId, secretAccessKey: unseal(r.secretAccessKey), password: unseal(r.password), region: r.region } : null
}

/** Sends one finished backup off-site and records the snapshot on its row. */
export async function pushOffsite(nodeId: string, b: { id: string, path: string, kind: string }, slug: string, log: (s: string) => void) {
  const repo = await offsiteRepo()
  if (!repo) throw new Error('No off-site repository is set up')
  log(`off-site: uploading to ${repo.repository}\n`)
  const snapshot = await useNode(nodeId).offsite.push(repo, b.path, [`stack:${slug}`, `kind:${b.kind}`, `backup:${b.id}`], log)
  await usePrisma().backup.update({ where: { id: b.id }, data: { offsiteSnapshot: snapshot, offsiteAt: new Date() } })
  log(`off-site: snapshot ${snapshot.slice(0, 8)}\n`)
}

/** Forgets off-site copies. Best effort: a failure is logged and returns false, a local delete stands. */
export async function forgetOffsite(nodeId: string, snapshots: (string | null)[], log: (s: string) => void): Promise<boolean> {
  const ids = snapshots.filter((s): s is string => !!s)
  if (!ids.length) return true
  const repo = await offsiteRepo()
  if (!repo) return false
  return useNode(nodeId).offsite.forget(repo, ids, log).then(() => true, (e) => {
    log(`off-site: forget failed: ${(e as Error).message}\n`)
    return false
  })
}
