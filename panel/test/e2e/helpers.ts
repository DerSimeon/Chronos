import { request, type APIRequestContext, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'

// Relative to panel/ (where playwright runs), same as playwright.config.ts.
export const STATE = 'test/e2e/.auth/user.json'
const RUN = 'test/e2e/.auth/run.json'

/** The throwaway account this run uses (written by auth.setup.ts). */
export interface Run { username: string, password: string, userId: string }
export const saveRun = (r: Run) => writeFileSync(RUN, JSON.stringify(r))
export const loadRun = (): Run => JSON.parse(readFileSync(RUN, 'utf8'))

/** API context signed in as the real admin (CHRONOS_E2E_USER / CHRONOS_E2E_PASSWORD). */
export async function adminApi(baseURL: string): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL })
  const r = await api.post('/api/v1/auth/login', { data: { username: process.env.CHRONOS_E2E_USER ?? 'admin', password: process.env.CHRONOS_E2E_PASSWORD ?? 'change-me' } })
  if (!r.ok()) throw new Error(`admin login failed: ${r.status()} (set CHRONOS_E2E_PASSWORD)`)
  return api
}

/** Fails the test on uncaught page errors and console errors (CSP violations, hydration mismatches). */
export function watchConsole(page: Page) {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    // 4xx/5xx the UI handles itself show up as "Failed to load resource"; those are asserted per test.
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text())
    // Dev only: Vue's warning names the node that differs (the error above only says that one did).
    if (m.type() === 'warning' && m.text().includes('Hydration')) errors.push(m.text().slice(0, 600))
  })
  return errors
}

/** goto + wait until Vue has hydrated: clicks before that hit server HTML without handlers (native form submits). */
export async function open(page: Page, url: string) {
  await page.goto(url)
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as { __vue_app__?: unknown } | null)?.__vue_app__)
  // Dev server: the Nuxt DevTools dock floats over the bottom-left of the page and swallows clicks there.
  await page.addStyleTag({ content: 'devframes-dock-embedded, nuxt-devtools-inspect-panel { display: none !important }' })
}
