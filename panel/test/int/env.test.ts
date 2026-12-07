import { describe, expect, it } from 'vitest'

/** Custom stack env against a running panel (CHRONOS_SMOKE_URL, CHRONOS_SMOKE_PASSWORD). One throwaway alpine stack. */
const URL_ = process.env.CHRONOS_SMOKE_URL
const B = `${URL_}/api/v1`
const tag = Date.now().toString(36)
let cookie = ''

async function api(method: string, p: string, body?: unknown) {
  const r = await fetch(B + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json }
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe.skipIf(!URL_)('custom stack env', { timeout: 180_000 }, () => {
  let id = ''

  it('setup', async () => {
    const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    // $$ so compose leaves $GREETING for the container's shell.
    const compose = 'services:\n  app:\n    image: alpine:3\n    user: "1000:1000"\n    command: ["sh", "-c", "printf %s \\"$$GREETING\\" > /data/env.txt; while true; do sleep 1; done"]\n    volumes:\n      - ./volumes/data:/data\n'
    const a = await api('POST', '/stacks', { name: `env-${tag}`, compose })
    expect(a.status, JSON.stringify(a.json)).toBe(201)
    id = a.json.id
    expect(a.json.env).toEqual({})
    expect(a.json.services).toEqual(['app'])
  })

  it('refuses bad names and unknown services', async () => {
    const bad = await api('PUT', `/stacks/${id}/env`, { env: { app: { '1X': 'a' }, web: { A: 'b' } } })
    expect(bad.status).toBe(422)
    expect(bad.json.data.code).toBe('invalid_env')
    expect(bad.json.data.issues).toHaveLength(2)
  })

  it('a value with $ reaches the container literally', async () => {
    const value = 'p$x${HOME}$$y'
    const r = await api('PUT', `/stacks/${id}/env`, { env: { app: { GREETING: value } } })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.env).toEqual({ app: { GREETING: value } })
    const up = await api('POST', `/stacks/${id}/up`)
    expect(up.status).toBe(202)
    let got = ''
    for (let i = 0; i < 60 && got !== value; i++) {
      await sleep(1000)
      const f = await api('GET', `/stacks/${id}/files/content?path=data%2Fenv.txt`)
      if (f.status === 200) got = String(f.json)
    }
    expect(got).toBe(value)
  })

  it('cleanup', async () => {
    expect((await api('DELETE', `/stacks/${id}?purge=true`)).status).toBeLessThan(300)
  })
})
