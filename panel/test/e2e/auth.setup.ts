import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test as setup } from '@playwright/test'
import { STATE, adminApi, open, saveRun } from './helpers'

setup('sign in through the UI, first-sign-in profile', async ({ page, baseURL }) => {
  mkdirSync(path.dirname(STATE), { recursive: true })
  const username = `e2e-${Date.now().toString(36)}`
  const password = `pw-${Math.random().toString(36).slice(2)}-x`
  const api = await adminApi(baseURL!)
  const u = await api.post('/api/v1/users', { data: { username, password, role: 'admin' } })
  expect(u.status(), await u.text()).toBe(201)
  saveRun({ username, password, userId: (await u.json()).id })

  await open(page, '/')
  await expect(page).toHaveURL(/\/login/)

  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill('wrong-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Invalid username or password')).toBeVisible()

  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()

  // Boot screen plays after sign-in, greets by name, then gets out of the way (its cookie lands in STATE).
  const boot = page.locator('[data-boot]')
  await expect(boot.getByText('Welcome', { exact: true })).toBeVisible() // first sign-in: not "Welcome back"
  await expect(boot.getByText(username)).toBeVisible()
  await expect(boot).toBeHidden()

  // New user: no language yet, so the welcome step comes first.
  await expect(page).toHaveURL(/\/welcome/)
  await page.getByLabel('Display name').fill('E2E Runner')
  await page.getByRole('radio', { name: 'English' }).check()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening), E2E Runner|^Working late, E2E Runner/ })).toBeVisible()

  await page.context().storageState({ path: STATE })
})
