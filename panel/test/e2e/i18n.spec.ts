import { expect, test } from '@playwright/test'
import { open } from './helpers'

test('switching the profile language changes the UI, and back', async ({ page }) => {
  await open(page, '/account')
  await page.getByRole('radio', { name: 'Deutsch' }).check()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Übersicht' })).toBeVisible()
  await page.getByRole('radio', { name: 'English' }).check()
  await page.getByRole('button', { name: 'Speichern', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Overview' })).toBeVisible()
})
