import { expect, test, type Page } from '@playwright/test'
import { STATE, adminApi, open, watchConsole } from './helpers'

/** Environment panel: add a variable, save, it comes back from the API; screenshot for a look. */
const name = `e2e-env-${Date.now().toString(36)}`
let page: Page
let errors: string[]
let stackId = ''

test.beforeAll(async ({ browser, baseURL }) => {
  page = await (await browser.newContext({ storageState: STATE })).newPage()
  errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  const r = await api.post('/api/v1/stacks', { data: { name, compose: 'services:\n  app:\n    image: alpine:3\n  worker:\n    image: alpine:3\n' } })
  expect(r.ok()).toBeTruthy()
  stackId = (await r.json()).id
  await api.dispose()
})
test.afterAll(async ({ baseURL }) => {
  const api = await adminApi(baseURL!)
  await api.delete(`/api/v1/stacks/${stackId}?purge=true`)
  await api.dispose()
  await page.context().close()
})

test('add a custom env var and save it', async ({ baseURL }) => {
  await open(page, `/stacks/${stackId}?tab=configuration`)
  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Environment', exact: true }) })
  await panel.getByRole('button', { name: 'Add variable' }).click()
  await panel.getByRole('textbox', { name: 'Name' }).first().fill('DATA_DIR')
  await panel.getByRole('textbox', { name: 'Value' }).first().fill('/data')
  // A second row with the same name is refused before anything is sent.
  await panel.getByRole('button', { name: 'Add variable' }).click()
  await panel.getByRole('textbox', { name: 'Name' }).last().fill('DATA_DIR')
  await panel.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('DATA_DIR is set twice for the same service.').first()).toBeVisible()
  await panel.getByRole('button', { name: 'Remove' }).last().click()
  await panel.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Run Up or Redeploy to apply.', { exact: true })).toBeVisible()
  await panel.screenshot({ path: 'test-results/env-panel.png' })
  const api = await adminApi(baseURL!)
  const s = await (await api.get(`/api/v1/stacks/${stackId}`)).json()
  await api.dispose()
  expect(s.env).toEqual({ app: { DATA_DIR: '/data' } })
  expect(errors).toEqual([])
})
