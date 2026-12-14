import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { STATE, adminApi, open, watchConsole } from './helpers'

/** pg restore of one database: the dialog lists the backup's databases, the hint follows the pick, the job restores only that one. */
const name = `e2e-pg-${Date.now().toString(36)}`
let page: Page
let errors: string[]
let stackId = ''

async function waitRun(api: APIRequestContext, res: Awaited<ReturnType<APIRequestContext['post']>>) {
  expect(res.status()).toBe(202)
  const { id } = await res.json()
  for (let i = 0; i < 240; i++) {
    const run = await (await api.get(`/api/v1/runs/${id}`)).json()
    if (run.status !== 'running') return run as { status: string, output: string }
    await new Promise(r => setTimeout(r, 1000))
  }
  throw new Error('job timed out')
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000) // first run pulls postgres
  page = await (await browser.newContext({ storageState: STATE })).newPage()
  errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  // No host port: the test only talks to it through the panel.
  const r = await api.post('/api/v1/stacks', { data: { name, template: 'postgres', internalPorts: ['PG_PORT'] } })
  expect(r.ok(), await r.text()).toBeTruthy()
  stackId = (await r.json()).id
  expect((await waitRun(api, await api.post(`/api/v1/stacks/${stackId}/up`))).status).toBe('success')
  // A database login brings a second database; retried until postgres accepts connections.
  for (let i = 0; ; i++) {
    const l = await api.post(`/api/v1/stacks/${stackId}/pg/logins`, { data: { name: 'e2eside', mode: 'database' } })
    if (l.ok()) break
    if (i > 60) throw new Error(`login create: ${l.status()} ${await l.text()}`)
    await new Promise(r => setTimeout(r, 1000))
  }
  expect((await waitRun(api, await api.post(`/api/v1/stacks/${stackId}/backups`, { data: { kind: 'pg' } }))).status).toBe('success')
  await api.dispose()
})
test.afterAll(async ({ baseURL }) => {
  const api = await adminApi(baseURL!)
  await api.delete(`/api/v1/stacks/${stackId}?purge=true`)
  await api.dispose()
  await page.context().close()
})

test('restore picks one database from the backup', async () => {
  await open(page, `/stacks/${stackId}?tab=backups`)
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /^Restore .*\.pg\.tar\?$/ })
  await expect(dialog.getByRole('radio', { name: 'All databases' })).toBeChecked()
  await expect(dialog.getByText('Every database in this backup is dropped')).toBeVisible()
  await dialog.getByRole('radio', { name: 'e2eside', exact: true }).click()
  await expect(dialog.getByText('Only e2eside is dropped and restored from this backup.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByText('restoring only e2eside; other databases untouched')).toBeVisible({ timeout: 60_000 })
  expect(errors).toEqual([])
})
