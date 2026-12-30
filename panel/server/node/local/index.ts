import { stat } from 'node:fs/promises'
import Docker from 'dockerode'
import type { NodeDriver } from '../driver'
import { containerUsage, listProjectContainers, publishedPorts, sendInput, streamStats } from './containers'
import { extractArchive } from './archive'
import { listDir, makeDir, move, openFile, readFile, remove, statPath, writeChunk, writeFile } from './files'
import { hostStats } from './host'
import { abs as backupAbs, backupFiles, hashBackup, readBackup, removeBackup, restoreFiles } from './backups'
import { packFolder } from './pack'
import { pgBackupDatabases, pgDump, pgExec, pgRestore } from './pg'
import { pgQuery } from './pg-query'
import { offsiteForget, offsiteInit, offsitePull, offsitePush } from './offsite'
import { stagedApply, stagedCheck, stagedClear, stagedRemove } from './staged'
import { clearSecretFiles, secretsConfigured, secretsHostDir, writeSecretFiles } from './secrets'
import { checkStorage, compose, composeConfig, composeLogs, ensureBindDirs, removeStackDir, stackDir, writeCompose } from './compose'

const HELPER_IMAGE = 'alpine:3.22'

/** Docker via DOCKER_HOST (the socket proxy in production); compose via the docker CLI with the same DOCKER_HOST. */
export function createLocalDriver(): NodeDriver {
  const docker = new Docker()
  return {
    async ping() {
      try {
        const v = await docker.version()
        return { ok: true, version: v.Version, apiVersion: v.ApiVersion }
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    },
    stats: hostStats,
    checkStorage,
    stackDir,
    composeConfig,
    writeCompose,
    compose,
    composeLogs,
    ensureBindDirs,
    removeStackDir: slug => removeStackDir(slug, dir => rmAsRoot(docker, dir)),
    projectContainers: () => listProjectContainers(docker),
    publishedPorts: () => publishedPorts(docker),
    sendInput: (slug, service, text) => sendInput(docker, slug, service, text),
    streamStats: (slug, service, onSample, onEnd) => streamStats(docker, slug, service, onSample, onEnd),
    containerUsage: () => containerUsage(docker),
    backups: {
      files: backupFiles,
      restoreFiles: (slug, rel, keep, log) => restoreFiles(slug, rel, keep, log, dir => rmAsRoot(docker, dir)),
      pgDump: (slug, service, user, db, rel, log) => pgDump(docker, slug, service, user, db, rel, log),
      pgRestore: (slug, service, user, db, rel, log, only) => pgRestore(docker, slug, service, user, db, rel, log, only),
      pgDatabases: rel => pgBackupDatabases(rel),
      read: readBackup,
      exists: rel => stat(backupAbs(rel)).then(() => true, () => false),
      sha256: hashBackup,
      remove: removeBackup
    },
    pg: {
      exec: (slug, service, user, db, script) => pgExec(docker, slug, service, user, db, script),
      query: (slug, service, q) => pgQuery(docker, slug, service, q)
    },
    offsite: { init: offsiteInit, push: offsitePush, pull: offsitePull, forget: offsiteForget },
    secrets: { configured: secretsConfigured, hostDir: secretsHostDir, write: writeSecretFiles, clear: clearSecretFiles },
    staged: { check: stagedCheck, apply: stagedApply, clear: stagedClear, remove: stagedRemove },
    files: { list: listDir, read: readFile, write: writeFile, writeChunk, mkdir: makeDir, move, remove, stat: statPath, open: openFile, extract: extractArchive, pack: packFolder },
    networks: {
      async ensure(name) {
        // Internal: containers talk to each other on it, but it has no route out (stacks keep their own default network for that).
        await docker.createNetwork({ Name: name, Driver: 'bridge', Internal: true, Labels: { 'chronos.network': name }, CheckDuplicate: true })
          .catch((e: { statusCode?: number }) => { if (e.statusCode !== 409) throw e })
      },
      async remove(name) {
        try {
          await docker.getNetwork(name).remove()
          return 'removed'
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode
          if (code === 404) return 'removed'
          if (code === 403 || code === 409) return 'in_use'
          throw e
        }
      }
    }
  }
}

/** Empties `dir` with a throwaway root container (the dir is inside the data root, so the socket proxy allows the bind). */
async function rmAsRoot(docker: Docker, dir: string) {
  const images = await docker.listImages({ filters: { reference: [HELPER_IMAGE] } })
  if (!images.length) {
    const stream = await docker.pull(HELPER_IMAGE)
    await new Promise((resolve, reject) => docker.modem.followProgress(stream, err => (err ? reject(err) : resolve(null))))
  }
  const c = await docker.createContainer({
    Image: HELPER_IMAGE,
    Cmd: ['sh', '-c', 'rm -rf /target/* /target/.[!.]* /target/..?* 2>/dev/null; true'],
    HostConfig: { Binds: [`${dir}:/target`], NetworkMode: 'none' },
    Labels: { 'chronos.helper': 'rm' }
  })
  try {
    await c.start()
    await c.wait()
  } finally {
    await c.remove({ force: true })
  }
}
