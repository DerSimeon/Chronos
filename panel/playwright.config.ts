import { defineConfig, devices } from '@playwright/test'

/**
 * Browser e2e against a running panel (dev server or the deploy compose):
 *   CHRONOS_E2E_URL=http://localhost:3000 CHRONOS_E2E_PASSWORD=<admin password> bun run test:e2e
 * setup creates a throwaway admin (e2e-*) and signs in through the UI; teardown removes it and its stacks.
 */
export default defineConfig({
  testDir: 'test/e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.CHRONOS_E2E_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US'
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/, teardown: 'teardown' },
    { name: 'teardown', testMatch: /cleanup\.teardown\.ts/ },
    {
      name: 'chromium',
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'], storageState: 'test/e2e/.auth/user.json' }
    }
  ]
})
