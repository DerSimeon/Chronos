import { expect, test, type Page } from '@playwright/test'
import { STATE, adminApi, open, watchConsole } from './helpers'

/** Staged deploys in the UI: switch a stack to staging, upload into the staged area, discard. */
const name = `e2e-stg-${Date.now().toString(36)}`
let page: Page
let errors: string[]
let stackId = ''

test.beforeAll(async ({ browser, baseURL }) => {
  page = await (await browser.newContext({ storageState: STATE })).newPage()
  errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  const r = await api.post('/api/v1/stacks', { data: { name, compose: 'services:\n  app:\n    image: alpine:3\n    command: ["sleep", "infinity"]\n' } })
  expect(r.ok()).toBeTruthy()
  stackId = (await r.json()).id
  expect((await api.put(`/api/v1/stacks/${stackId}/staging`, { data: { enabled: true } })).ok()).toBeTruthy()
  await api.dispose()
})
test.afterAll(async ({ baseURL }) => {
  const api = await adminApi(baseURL!)
  await api.delete(`/api/v1/stacks/${stackId}`)
  await api.dispose()
  await page.context().close()
})

test('upload into staged, then discard all', async () => {
  await open(page, `/stacks/${stackId}`)
  await page.getByRole('tab', { name: 'Files', exact: true }).click()
  await page.getByRole('tab', { name: 'Staged (0)' }).click()
  await page.locator('input[type=file]').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await expect(page.getByRole('button', { name: 'a.txt' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Staged (1)' })).toBeVisible()
  await page.getByRole('button', { name: 'Discard all' }).click()
  await page.getByRole('dialog', { name: 'Discard all staged files?' }).getByRole('button', { name: 'Discard all' }).click()
  await expect(page.getByRole('tab', { name: 'Staged (0)' })).toBeVisible()
  expect(errors).toEqual([])
})
