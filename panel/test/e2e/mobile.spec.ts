import { expect, test } from '@playwright/test'
import { open } from './helpers'

test.use({ viewport: { width: 390, height: 844 } })

for (const path of ['/', '/stacks', '/audit', '/users', '/tokens', '/service-accounts', '/schedules', '/backups', '/access/roles']) {
  test(`no horizontal overflow at phone width: ${path}`, async ({ page }) => {
    await open(page, path)
    await page.waitForLoadState('networkidle')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
}
