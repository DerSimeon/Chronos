import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

test('a file over 50 MB is uploaded in pieces and arrives whole', async ({ baseURL }) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'chronos-e2e-')), 'big.bin')
  const data = Buffer.alloc(60 * 1024 * 1024, 7)
  data.write('end', data.length - 3)
  writeFileSync(file, data)
  await open(page, `/stacks/${stackId}`)
  await page.getByRole('tab', { name: 'Files', exact: true }).click()
  const pieces: string[] = []
  page.on('request', r => r.url().includes('/files/chunk') && pieces.push(r.url()))
  await page.locator('input[type=file]').setInputFiles(file)
  await expect(page.getByRole('button', { name: 'big.bin', exact: true })).toBeVisible({ timeout: 60_000 })
  expect(pieces).toHaveLength(2)
  const api = await adminApi(baseURL!)
  const got = await (await api.get(`/api/v1/stacks/${stackId}/files/content?path=big.bin`)).body()
  await api.dispose()
  expect(got.length).toBe(data.length)
  expect(got.subarray(-3).toString()).toBe('end')
  rmSync(path.dirname(file), { recursive: true, force: true })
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
