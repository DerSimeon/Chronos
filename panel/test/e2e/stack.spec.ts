import { expect, test, type Page } from '@playwright/test'
import { STATE, open, watchConsole } from './helpers'

/** One stack through its life in the UI: create, deploy, files, backup, schedule, down. */
test.describe.configure({ mode: 'serial' })

const name = `e2e-${Date.now().toString(36)}`
const compose = [
  'services:',
  '  app:',
  '    image: alpine:3',
  '    command: ["sh", "-c", "while true; do echo tick; sleep 1; done"]',
  '    volumes:',
  '      - ./volumes/data:/data',
  ''
].join('\n')
let page: Page
let errors: string[]
let stackUrl = ''

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ storageState: STATE })).newPage()
  errors = watchConsole(page)
})
test.afterAll(() => page.context().close())

/** Waits for the run-output modal to show a final status, then closes it. */
async function finishRun(expected: 'success' | 'failed' = 'success') {
  // By name: in dev the Nuxt DevTools prompt is a dialog too.
  const dialog = page.getByRole('dialog', { name: 'Run output' })
  await expect(dialog.getByText(expected, { exact: true })).toBeVisible({ timeout: 90_000 })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
}

test('create a raw compose stack', async () => {
  await open(page, '/stacks/new')
  await page.getByRole('button', { name: /Raw compose/ }).click()
  await page.getByLabel('Name').fill(name)
  // The default form keeps its PORT variable from the nginx example; unused variables are fine.
  await page.getByLabel('compose.yml').fill(compose)
  await page.getByRole('button', { name: 'Create stack' }).click()
  await expect(page).toHaveURL(/\/stacks\/[0-9a-f-]{36}$/)
  stackUrl = page.url()
})

test('linter refuses a privileged service', async () => {
  const p = await page.context().newPage()
  await open(p, '/stacks/new')
  await p.getByRole('button', { name: /Raw compose/ }).click()
  await p.getByLabel('Name').fill(`${name}-bad`)
  await p.getByLabel('compose.yml').fill('services:\n  a:\n    image: alpine\n    privileged: true\n')
  await p.getByRole('button', { name: 'Create stack' }).click()
  await expect(p.getByText('services.a.privileged')).toBeVisible()
  await expect(p).toHaveURL(/\/stacks\/new$/)
  await p.close()
})

test('Start deploys and the service runs', async () => {
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await finishRun()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled()
  await page.getByRole('tab', { name: 'Services' }).click()
  await expect(page.getByRole('cell', { name: 'app', exact: true })).toBeVisible()
})

test('files tab lists the bind directory', async () => {
  await page.getByRole('tab', { name: 'Files' }).click()
  await expect(page.getByText('data', { exact: true }).first()).toBeVisible()
})

test('edit a file: Save keeps the editor open, Save & close closes it', async () => {
  await page.getByRole('button', { name: 'New file' }).click()
  await page.getByRole('dialog', { name: 'New file' }).getByRole('textbox').fill('notes.txt')
  await page.getByRole('button', { name: 'OK' }).click()
  await page.getByRole('button', { name: 'notes.txt' }).click()
  const editor = page.getByRole('dialog', { name: 'notes.txt' })
  await editor.getByRole('textbox').fill('one')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved notes.txt').first()).toBeVisible()
  await expect(editor).toBeVisible()
  await editor.getByRole('textbox').fill('two')
  await editor.getByRole('button', { name: 'Save & close' }).click()
  await expect(editor).toBeHidden()
  await page.getByRole('button', { name: 'notes.txt' }).click()
  await expect(editor.getByRole('textbox')).toHaveValue('two')
  await page.keyboard.press('Escape')
})

test('back up files and see it listed', async () => {
  await page.getByRole('tab', { name: 'Backups' }).click()
  await expect(page.getByText('No backups')).toBeVisible()
  await page.getByRole('button', { name: 'Back up files' }).click()
  await finishRun()
  await expect(page.getByText(/-files-[0-9a-f]{8}\.tar\.gz/)).toBeVisible()
  await expect(page.getByText('OK', { exact: true })).toBeVisible()
})

test('create a schedule with the daily preset', async () => {
  await page.getByRole('tab', { name: 'Schedules' }).click()
  await page.getByRole('button', { name: 'New schedule' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New schedule' })
  await dialog.getByLabel('Name').fill('e2e-nightly')
  await dialog.getByRole('combobox').first().click()
  await page.getByRole('option', { name: 'Restart' }).click()
  await dialog.getByRole('button', { name: 'Daily 04:00' }).click()
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('e2e-nightly')).toBeVisible()
  await expect(page.getByText('0 4 * * *')).toBeVisible()
  await expect(page.getByText('restart all', { exact: true })).toBeVisible()
})

test('overview card shows CPU and memory sparklines', async () => {
  // The panel samples every 15 s; the card shows the lines once the stack has history.
  await open(page, '/')
  await expect(page.getByRole('img', { name: `${name} CPU over the last few minutes` })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('img', { name: `${name} Memory over the last few minutes` })).toBeVisible()
  await open(page, stackUrl)
})

test('Stop stops the stack; run history has the runs', async () => {
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await finishRun()
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeEnabled()
  await page.getByRole('tab', { name: 'Schedules' }).click()
  for (const a of ['Up', 'Down', 'Backup files']) await expect(page.getByRole('cell', { name: a, exact: true }).first()).toBeVisible()
  expect(errors).toEqual([])
})

test('Kill all services from the More menu', async () => {
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await finishRun()
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Kill all services' }).click()
  await expect(page.getByText('All services: kill done').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Services' }).click()
  await expect(page.getByText('EXIT 137', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})
