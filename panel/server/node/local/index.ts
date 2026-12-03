import Docker from 'dockerode'
import type { NodeDriver } from '../driver'

/** Talks to Docker via DOCKER_HOST (the socket proxy in production). */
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
    }
  }
}
