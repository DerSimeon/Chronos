import { expect, test, type Page } from '@playwright/test'
import { zip } from '../archive-fixtures'
import { STATE, adminApi, open, watchConsole } from './helpers'

/** Extract an uploaded zip from the file browser: the job output shows, the unpacked folder appears. */
const name = `e2e-zip-${Date.now().toString(36)}`
let page: Page
let errors: string[]
let stackId = ''

test.beforeAll(async ({ browser, baseURL }) => {
  page = await (await browser.newContext({ storageState: STATE })).newPage()
  errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  const r = await api.post('/api/v1/stacks', { data: { name, compose: 'services:\n  app:\n    image: alpine:3\n' } })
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

test('extract here unpacks next to the archive', async () => {
  await open(page, `/stacks/${stackId}`)
  await page.getByRole('tab', { name: 'Files', exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({ name: 'pack.zip', mimeType: 'application/zip', buffer: zip([{ name: 'world/level.dat', data: 'lvl' }]) })
  await expect(page.getByRole('button', { name: 'pack.zip' })).toBeVisible()
  await page.getByRole('button', { name: 'Extract here' }).click()
  const dialog = page.getByRole('dialog', { name: 'Extracting archive' })
  await expect(dialog.getByText('1 files (3 B)')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'world' })).toBeVisible()
  expect(errors).toEqual([])
})
