import { expect, test } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import { adminApi, open, watchConsole } from './helpers'

/** Access features: custom roles, invite links with stack access, token renew. */
test.describe.configure({ mode: 'serial' })

const tag = Date.now().toString(36)
const role = `e2e-${tag}`

test('custom role: create from viewer, grant a permission, delete', async ({ page, baseURL }) => {
  const errors = watchConsole(page)
  await open(page, '/access/roles')
  await page.getByRole('button', { name: 'New role' }).click()
  const dialog = page.getByRole('dialog', { name: 'New role' })
  await dialog.getByLabel('Name').fill(role)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('columnheader', { name: new RegExp(role) })).toBeVisible()

  const box = page.getByRole('checkbox', { name: `${role}: server:console` })
  await expect(box).not.toBeChecked()
  await box.click()
  await expect(box).toBeChecked()
  const api = await adminApi(baseURL!)
  const saved = (await (await api.get('/api/v1/roles')).json() as { name: string, scopes: string[] }[]).find(r => r.name === role)
  expect(saved?.scopes).toContain('server:console')
  // admin's column is fixed: no checkboxes there
  await expect(page.getByRole('checkbox', { name: 'admin: server:console' })).toHaveCount(0)

  await page.getByRole('button', { name: `Delete role ${role}` }).click()
  await expect(page.getByRole('columnheader', { name: new RegExp(role) })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('invite link: a viewer limited to one stack signs up with a password', async ({ page, browser, baseURL }) => {
  const errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  const created = await api.post('/api/v1/stacks', { data: { name: `e2e-inv-${tag}`, compose: 'services:\n  app:\n    image: alpine:3\n' } })
  expect(created.status(), await created.text()).toBe(201)
  const stack = await created.json() as { id: string, name: string }

  await open(page, '/users')
  await page.getByRole('button', { name: 'Invite link' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite link' })
  await dialog.getByRole('button', { name: 'Stack access' }).click()
  await page.getByRole('option', { name: stack.name }).click()
  await page.keyboard.press('Escape')
  await dialog.getByLabel('Note').fill(`e2e ${tag}`)
  await dialog.getByRole('button', { name: 'Create' }).click()
  const url = (await page.locator('code').filter({ hasText: '/invite/inv_' }).textContent())!.trim()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('cell', { name: `e2e ${tag}` })).toBeVisible()

  // The invitee: a fresh browser without a session.
  // Empty state: newContext() would inherit the project's signed-in storageState.
  const guest = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage()
  const guestErrors = watchConsole(guest)
  await open(guest, url)
  await expect(guest.getByText('You are invited to Chronos as viewer')).toBeVisible()
  const username = `e2e-guest-${tag}`
  await guest.getByLabel('Username').fill(username)
  await guest.getByLabel('Password', { exact: true }).fill('guest-pass-123')
  await guest.getByLabel('Repeat password').fill('guest-pass-123')
  await guest.getByRole('button', { name: 'Create account' }).click()
  await expect(guest).toHaveURL(/\/welcome/, { timeout: 20_000 })
  await guest.getByLabel('Display name').fill('Guest')
  await guest.getByRole('radio', { name: 'English' }).check()
  await guest.getByRole('button', { name: 'Continue' }).click()
  await expect(guest).toHaveURL(/\/$/)

  // Only the invited stack, and viewer rights (no Start button on it).
  const visible = await (await guest.request.get('/api/v1/stacks')).json() as { id: string }[]
  expect(visible.map(s => s.id)).toEqual([stack.id])
  await open(guest, `/stacks/${stack.id}`)
  await expect(guest.getByRole('heading', { name: stack.name })).toBeVisible()
  await expect(guest.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0)

  // The link works once.
  await open(guest, url)
  await expect(guest.getByText('This invite link is invalid, expired or already used')).toBeVisible()
  expect(guestErrors).toEqual([])
  await guest.context().close()

  await open(page, '/users')
  await expect(page.getByRole('cell', { name: new RegExp(`joined · ${username}`, 'i') })).toBeVisible()
  const users = await (await api.get('/api/v1/users')).json() as { id: string, username: string }[]
  await api.delete(`/api/v1/users/${users.find(u => u.username === username)!.id}`)
  expect(errors).toEqual([])
})

test('new token limited to one stack only sees that stack', async ({ page, playwright, baseURL }) => {
  const errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  const created = await api.post('/api/v1/stacks', { data: { name: `e2e-tok-${tag}`, compose: 'services:\n  app:\n    image: alpine:3\n' } })
  expect(created.status(), await created.text()).toBe(201)
  const stack = await created.json() as { id: string, name: string }
  const name = `e2e-scoped-${tag}`

  await open(page, '/tokens')
  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API token' })
  await dialog.getByLabel('Name').fill(name)
  await dialog.locator('[id="token-scope-stack:read"]').click()
  await dialog.getByRole('button', { name: 'Stack access' }).click()
  await page.getByRole('option', { name: stack.name }).click()
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'Create' }).click()
  const token = (await page.locator('code').filter({ hasText: /^chr_/ }).textContent())!.trim()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('row', { name: new RegExp(name) }).getByText('1 stack(s) only')).toBeVisible()

  const asToken = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { authorization: `Bearer ${token}` } })
  const visible = await (await asToken.get('/api/v1/stacks')).json() as { id: string }[]
  expect(visible.map(s => s.id)).toEqual([stack.id])
  await asToken.dispose()

  const list = await (await page.request.get('/api/v1/tokens')).json() as { id: string, name: string }[]
  await page.request.delete(`/api/v1/tokens/${list.find(x => x.name === name)!.id}`)
  expect(errors).toEqual([])
})

test('Renew 90d extends an expiring token', async ({ page }) => {
  const name = `e2e-renew-${tag}`
  const t = await page.request.post('/api/v1/tokens', { data: { name, scopes: ['stack:read'], expiresInDays: 3 } })
  expect(t.status(), await t.text()).toBe(201)
  const { id } = await t.json() as { id: string }

  await open(page, '/tokens')
  const row = page.getByRole('row', { name: new RegExp(name) })
  await row.getByRole('button', { name: 'Renew 90d' }).click()
  await expect(page.getByText(`${name} renewed for 90 days`).first()).toBeVisible()
  const list = await (await page.request.get('/api/v1/tokens')).json() as { id: string, expiresAt: string }[]
  expect(new Date(list.find(x => x.id === id)!.expiresAt).getTime()).toBeGreaterThan(Date.now() + 85 * 86_400_000)
  await page.request.delete(`/api/v1/tokens/${id}`)
})

test('connected agent: signed in through OAuth, listed, disconnected', async ({ page, baseURL }) => {
  const errors = watchConsole(page)
  const name = `e2e-agent-${tag}`
  const reg = await (await page.request.post('/oauth/register', { data: { client_name: name, redirect_uris: ['http://127.0.0.1:9/cb'] } })).json() as { client_id: string }
  const verifier = randomBytes(40).toString('base64url')
  const req = {
    response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', resource: `${baseURL}/mcp`,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'
  }
  // The consent page as the user sees it: reads pre-ticked, admin-level needs a second click.
  await page.route('http://127.0.0.1:9/**', r => r.fulfill({ body: 'ok' }))
  await open(page, `/oauth/authorize?${new URLSearchParams(req)}`)
  await expect(page.getByText(name)).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'stack:read' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'stack:deploy' })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'admin:audit' })).not.toBeChecked()
  await page.getByRole('checkbox', { name: 'admin:audit' }).click()
  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'admin:audit' })).toBeVisible()
  const callback = page.waitForURL(/^http:\/\/127\.0\.0\.1:9\/cb\?/)
  await page.getByRole('button', { name: 'Allow admin access' }).click()
  await callback
  const code = new URL(page.url()).searchParams.get('code')!
  expect(code).toBeTruthy()
  const tok = await (await page.request.post('/oauth/token', {
    form: { grant_type: 'authorization_code', code, redirect_uri: req.redirect_uri, client_id: reg.client_id, code_verifier: verifier, resource: req.resource }
  })).json() as { access_token: string }
  const mcp = () => page.request.post('/mcp', {
    headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
  })
  expect((await mcp()).status()).toBe(200)

  await open(page, '/tokens')
  const row = page.getByRole('row', { name: new RegExp(name) })
  await expect(row.getByText('admin:audit')).toBeVisible()
  await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(1) // not in the API token list too
  await row.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByText(`${name} disconnected`).first()).toBeVisible()
  await expect(row).toBeHidden()
  expect((await mcp()).status()).toBe(401)
  expect(errors).toEqual([])
})
