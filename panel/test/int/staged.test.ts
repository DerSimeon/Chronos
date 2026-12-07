import { describe, it } from 'vitest'

/**
 * Staged deploys against a running panel (CHRONOS_SMOKE_URL). Staging a file over HTTP (`?area=staged`,
 * `GET /staged`) arrives with Task 6; these cases are filled in then. The ordering and locking rules are covered
 * by test/unit/staged-start.test.ts with a mocked driver.
 */
describe.skipIf(!process.env.CHRONOS_SMOKE_URL)('staged deploys (needs Task 6 endpoints)', () => {
  it.todo('stage x.txt, restart the primary service: x.txt is live in volumes, GET /staged count is 0')
  it.todo('restart a non-primary service with a file staged: the file stays staged')
  it.todo('up on a running stack: the file stays staged, the job log says it waits for the next restart')
  it.todo('restart the primary service while a backup job runs: 409 busy')
})
