import { expect, test } from '@playwright/test'
import { adminApi, open, watchConsole } from './helpers'

test('pages update without a reload when someone else changes something', async ({ page, baseURL }) => {
  const errors = watchConsole(page)
  const name = `e2elive${Date.now().toString(36)}`
  await open(page, '/networks')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Another session (the admin API context) creates and removes a network; this tab never reloads.
  const api = await adminApi(baseURL!)
  try {
    expect((await api.post('/api/v1/networks', { data: { name } })).ok()).toBe(true)
    await expect(page.getByText(name, { exact: true })).toBeVisible({ timeout: 5000 })
    expect((await api.delete(`/api/v1/networks/${name}`)).ok()).toBe(true)
    await expect(page.getByText(name, { exact: true })).toHaveCount(0, { timeout: 5000 })
  } finally {
    await api.delete(`/api/v1/networks/${name}`)
    await api.dispose()
  }
  expect(errors).toEqual([])
})
