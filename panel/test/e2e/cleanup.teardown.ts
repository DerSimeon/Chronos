import { test as teardown } from '@playwright/test'
import { adminApi, loadRun } from './helpers'

teardown('remove the e2e user and its stacks', async ({ baseURL }) => {
  const api = await adminApi(baseURL!)
  const stacks = await (await api.get('/api/v1/stacks')).json() as { id: string, slug: string }[]
  for (const s of stacks.filter(s => s.slug.startsWith('e2e-'))) await api.delete(`/api/v1/stacks/${s.id}?purge=true`)
  const run = (() => {
    try {
      return loadRun()
    } catch {
      return null
    }
  })()
  if (run) await api.delete(`/api/v1/users/${run.userId}`)
})
