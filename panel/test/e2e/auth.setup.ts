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

  // New user: no language yet, so the welcome step comes first.
  await expect(page).toHaveURL(/\/welcome/)
  await page.getByLabel('Display name').fill('E2E Runner')
  await page.getByRole('radio', { name: 'English' }).check()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText('E2E Runner')).toBeVisible()

  await page.context().storageState({ path: STATE })
})
