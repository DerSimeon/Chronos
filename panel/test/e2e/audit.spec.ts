import { expect, test } from '@playwright/test'
import { open } from './helpers'

test('audit log filters by action prefix and result', async ({ page }) => {
  await open(page, '/audit')
  await page.getByPlaceholder('Action prefix, e.g. token.').fill('auth.')
  const actions = page.locator('tbody tr td:nth-child(3)')
  await expect(actions.first()).toHaveText(/^auth\./)
  for (const a of await actions.allInnerTexts()) expect(a).toMatch(/^auth\./)
  // Setup's deliberate wrong password is in there, marked denied.
  await page.getByRole('combobox').click()
  await page.getByRole('option', { name: 'denied' }).click()
  await expect(page.locator('tbody tr').first()).toContainText('denied')
})
