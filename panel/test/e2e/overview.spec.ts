import { expect, test } from '@playwright/test'
import { open, watchConsole } from './helpers'

test('overview: KPI cards with host stats, no console errors', async ({ page }) => {
  const errors = watchConsole(page)
  await open(page, '/')
  for (const k of ['Stacks running', 'Host CPU', 'Host memory']) await expect(page.getByText(k, { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: /Host CPU over/ })).toBeVisible()
  await page.reload()
  await page.waitForLoadState('networkidle')
  expect(errors).toEqual([])
})
