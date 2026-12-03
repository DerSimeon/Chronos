import { expect, test } from '@playwright/test'
import { open, watchConsole } from './helpers'

test('overview: Docker reachable, host gauges, no console errors', async ({ page }) => {
  const errors = watchConsole(page)
  await open(page, '/')
  // The node badge in the top strip carries the Docker version once /node/ping answers.
  await expect(page.getByText(/docker \d+\.\d+/i).first()).toBeVisible()
  for (const g of ['CPU', 'MEM', 'DISK']) await expect(page.getByText(g, { exact: true }).first()).toBeVisible()
  await page.reload()
  await page.waitForLoadState('networkidle')
  expect(errors).toEqual([])
})
