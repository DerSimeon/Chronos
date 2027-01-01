import { expect, test, type Page } from '@playwright/test'
import { STATE, adminApi, open, watchConsole } from './helpers'

/** Backup settings dialog: limits, rule, pinned switch and filter are saved and shown again. */
const name = `e2e-bset-${Date.now().toString(36)}`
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

test('backup settings are saved and shown again', async () => {
  await open(page, `/stacks/${stackId}?tab=backups`)
  await page.getByRole('button', { name: 'Backup settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Backup settings' })
  await dialog.getByRole('spinbutton', { name: 'Most file backups' }).fill('5')
  await dialog.getByRole('radio', { name: /Stop backing up/ }).click()
  await dialog.getByRole('switch', { name: 'Pinned backups count towards the limit' }).click()
  await dialog.getByRole('radio', { name: 'Only', exact: true }).click()
  await dialog.getByRole('textbox', { name: 'Paths under volumes/' }).fill('world\nplugins/x')
  await dialog.getByRole('switch', { name: 'Back up on restart' }).click()
  await dialog.getByRole('spinbutton', { name: 'At most every (hours)' }).fill('24')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: 'Backup settings' }).click()
  await expect(dialog.getByRole('spinbutton', { name: 'Most file backups' })).toHaveValue('5')
  await expect(dialog.getByRole('radio', { name: /Stop backing up/ })).toBeChecked()
  await expect(dialog.getByRole('switch', { name: 'Pinned backups count towards the limit' })).toBeChecked()
  await expect(dialog.getByRole('textbox', { name: 'Paths under volumes/' })).toHaveValue('world\nplugins/x')
  await expect(dialog.getByRole('switch', { name: 'Back up on restart' })).toBeChecked()
  await expect(dialog.getByRole('spinbutton', { name: 'At most every (hours)' })).toHaveValue('24')
  await expect(dialog.getByRole('combobox', { name: 'Also dump the database of' })).toContainText('No other stack')

  // A bad path is refused with the reason, the dialog stays open.
  await dialog.getByRole('textbox', { name: 'Paths under volumes/' }).fill('../etc')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings not saved', { exact: true })).toBeVisible()
  await expect(dialog).toBeVisible()
  expect(errors).toEqual([])
})
