import { expect, test } from '@playwright/test'
import { adminApi, open, watchConsole } from './helpers'

const report = {
  online: 3,
  servers: [
    { name: 'e2e-lobby', address: '10.0.0.2:25565', online: true, players: ['Steve', 'Alex'] },
    { name: 'e2e-survival', address: '10.0.0.3:25565', online: true, players: ['Notch'] },
    { name: 'e2e-creative', address: '10.0.0.4:25565', online: false, players: [] }
  ]
}

test('minecraft: backend card opens players, another swaps, the same closes', async ({ page, baseURL }) => {
  const errors = watchConsole(page)
  const api = await adminApi(baseURL!)
  try {
    expect((await api.post('/api/v1/mc/report', { data: report })).status()).toBe(204)
  } finally {
    await api.dispose()
  }
  await open(page, '/minecraft')
  const card = (name: string) => page.getByRole('button', { name: new RegExp(name) })
  await expect(card('e2e-creative')).toContainText('Offline')

  await card('e2e-lobby').click()
  await expect(page.getByRole('heading', { name: 'e2e-lobby' })).toBeVisible()
  await expect(page.getByText('Alex', { exact: true })).toBeVisible()

  await card('e2e-survival').click()
  await expect(page.getByRole('heading', { name: 'e2e-survival' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'e2e-lobby' })).toHaveCount(0)
  await expect(page.getByText('Notch', { exact: true })).toBeVisible()

  await card('e2e-survival').click()
  await expect(page.getByRole('heading', { name: 'e2e-survival' })).toHaveCount(0)
  expect(errors).toEqual([])
})
