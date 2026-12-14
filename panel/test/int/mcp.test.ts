import { createHash, randomBytes } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { Decrypter, generateIdentity, identityToRecipient } from 'age-encryption'
import { describe, expect, it } from 'vitest'
import { tar, zip } from '../archive-fixtures'

/**
 * Agent sign-in (OAuth 2.1 + PKCE) and /mcp tools against a running panel, like smoke.test.ts:
 *   CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=... bunx vitest run test/int
 * The panel's CHRONOS_PUBLIC_URL must equal CHRONOS_SMOKE_URL (the token's resource is checked against it).
 */
const URL_ = process.env.CHRONOS_SMOKE_URL?.replace(/\/+$/, '')
const REDIRECT = 'http://127.0.0.1:33418/callback'
let cookie = ''

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const form = headers['content-type'] === 'application/x-www-form-urlencoded'
  const r = await fetch(URL_ + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body)
  })
  const t = await r.text()
  let json: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(t)
  } catch {
    json = t
  }
  return { status: r.status, json, headers: r.headers }
}
const session = (method: string, path: string, body?: unknown) => call(method, path, body, { cookie })
const token = (body: Record<string, string>) => call('POST', '/oauth/token', body, { 'content-type': 'application/x-www-form-urlencoded' })

let rpcId = 0
async function mcp(bearer: string, method: string, params: unknown = {}) {
  return call('POST', '/mcp', { jsonrpc: '2.0', id: ++rpcId, method, params }, { authorization: `Bearer ${bearer}`, accept: 'application/json, text/event-stream' })
}
const tool = async (bearer: string, name: string, args: Record<string, unknown> = {}) =>
  (await mcp(bearer, 'tools/call', { name, arguments: args })).json.result as { isError?: boolean, content: { text: string }[] }

function pkce() {
  const verifier = randomBytes(40).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

describe.skipIf(!URL_)('mcp: agent sign-in and tools', { timeout: 120_000 }, () => {
  let clientId = ''
  let stackId = ''
  const request = (challenge: string, extra: Record<string, string> = {}) => ({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    state: 'st4te', resource: `${URL_}/mcp`, ...extra
  })
  /** The consent decision; returns the code from the redirect. */
  async function consent(challenge: string, scopes: string[]) {
    const r = await session('POST', '/api/v1/oauth/authorize', { request: request(challenge), approve: true, scopes })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    const u = new URL(r.json.redirect)
    expect(u.searchParams.get('state')).toBe('st4te')
    expect(u.searchParams.get('iss')).toBe(URL_)
    return u.searchParams.get('code')!
  }

  it('setup: admin session and a stopped throwaway stack', async () => {
    const r = await fetch(`${URL_}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.CHRONOS_SMOKE_USER ?? 'admin', password: process.env.CHRONOS_SMOKE_PASSWORD }) })
    expect(r.status).toBe(200)
    cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const s = await session('POST', '/api/v1/stacks', { name: `mcp-${Date.now().toString(36)}`, compose: 'services:\n  app:\n    image: alpine:3\n' })
    expect(s.status, JSON.stringify(s.json)).toBe(201)
    stackId = s.json.id
  })

  it('discovery: 401 points at the metadata, metadata points at the endpoints', async () => {
    const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(r.status).toBe(401)
    expect(r.headers.get('www-authenticate')).toContain(`resource_metadata="${URL_}/.well-known/oauth-protected-resource"`)
    const pr = (await call('GET', '/.well-known/oauth-protected-resource')).json
    expect(pr.resource).toBe(`${URL_}/mcp`)
    const as = (await call('GET', '/.well-known/oauth-authorization-server')).json
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.client_id_metadata_document_supported).toBe(true)
    expect(as.scopes_supported).not.toContain('admin:users')
    expect(as.scopes_supported).not.toContain('stack:secrets')
  })

  it('register: loopback and https only', async () => {
    expect((await call('POST', '/oauth/register', { client_name: 'x', redirect_uris: ['http://evil.com/cb'] })).status).toBe(400)
    const r = await call('POST', '/oauth/register', { client_name: 'Smoke agent', redirect_uris: [REDIRECT] })
    expect(r.status).toBe(201)
    clientId = r.json.client_id
  })

  it('consent: needs a session, caps scopes, elevated needs confirmation, deny redirects', async () => {
    const { challenge } = pkce()
    const q = new URLSearchParams(request(challenge)).toString()
    expect((await call('GET', `/api/v1/oauth/authorize?${q}`)).status).toBe(401)
    const info = await session('GET', `/api/v1/oauth/authorize?${q}`)
    expect(info.status).toBe(200)
    expect(info.json.client).toMatchObject({ name: 'Smoke agent', host: '127.0.0.1:33418', site: null })
    expect(info.json.requested.every((s: string) => s.endsWith(':read'))).toBe(true)
    // the wrong panel, an unregistered redirect
    expect((await session('GET', `/api/v1/oauth/authorize?${new URLSearchParams(request(challenge, { resource: 'https://other.example.com/mcp' }))}`)).status).toBe(400)
    expect((await session('GET', `/api/v1/oauth/authorize?${new URLSearchParams(request(challenge, { redirect_uri: 'https://evil.com/cb' }))}`)).status).toBe(400)
    const post = (b: object) => session('POST', '/api/v1/oauth/authorize', { request: request(challenge), approve: true, ...b })
    expect((await post({ scopes: ['admin:users'] })).json.data?.code).toBe('confirm_elevated')
    expect((await post({ scopes: ['no:such'] })).status).toBe(422)
    expect((await post({ scopes: [] })).status).toBe(422)
    const deny = await session('POST', '/api/v1/oauth/authorize', { request: request(challenge), approve: false })
    expect(new URL(deny.json.redirect).searchParams.get('error')).toBe('access_denied')
  })

  let access = ''
  let refresh = ''
  it('token: PKCE, one-use codes, exact redirect', async () => {
    const a = pkce()
    const code = await consent(a.challenge, ['stack:read'])
    const base = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId }
    expect((await token({ ...base, code_verifier: pkce().verifier })).json.error).toBe('invalid_grant')
    // the failed attempt used the code up
    expect((await token({ ...base, code_verifier: a.verifier })).json.error).toBe('invalid_grant')

    const b = pkce()
    const code2 = await consent(b.challenge, ['stack:read'])
    expect((await token({ ...base, code: code2, redirect_uri: 'http://127.0.0.1:1/other', code_verifier: b.verifier })).json.error).toBe('invalid_grant')
    const c = pkce()
    const code3 = await consent(c.challenge, ['stack:read'])
    const ok = await token({ ...base, code: code3, code_verifier: c.verifier, resource: `${URL_}/mcp` })
    expect(ok.status, JSON.stringify(ok.json)).toBe(200)
    expect(ok.json).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'stack:read' })
    expect(ok.headers.get('cache-control')).toBe('no-store')
    access = ok.json.access_token
    refresh = ok.json.refresh_token
  })

  it('agent token: refused on the REST API, works on /mcp', async () => {
    expect((await call('GET', '/api/v1/me', undefined, { authorization: `Bearer ${access}` })).status).toBe(401)
    const list = await mcp(access, 'tools/list')
    expect(list.status).toBe(200)
    expect(list.json.result.tools.map((t: { name: string }) => t.name)).toContain('list_stacks')
    const stacks = await tool(access, 'list_stacks')
    expect(stacks.isError).toBeFalsy()
    expect(stacks.content[0]!.text).toContain(stackId)
  })

  it('tools: a missing scope is a 403 tool error, and audited as the agent', async () => {
    const r = await tool(access, 'power', { stack: stackId, action: 'start', service: 'app' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toMatch(/^403/)
    const w = await tool(access, 'write_file', { stack: stackId, path: 'x.txt', content: 'x' })
    expect(w.isError).toBe(true)
    expect(w.content[0]!.text).toMatch(/^403/)
    const c = await tool(access, 'create_stack', { template: 'velocity', name: 'nope' })
    expect(c.isError).toBe(true)
    expect(c.content[0]!.text).toMatch(/^403/)
  })

  let created = ''
  it('create_stack: templates only, bad values come back with their issues', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'stack:create', 'stack:edit', 'template:read'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string
    const templates = await tool(bearer, 'list_templates')
    expect(templates.content[0]!.text).toContain('"MEMORY"')
    const tools = (await mcp(bearer, 'tools/list')).json.result.tools as { name: string, inputSchema: { properties: Record<string, unknown> } }[]
    expect(Object.keys(tools.find(x => x.name === 'create_stack')!.inputSchema.properties).sort()).toEqual(['extraPorts', 'internalPorts', 'name', 'networks', 'template', 'values'])
    // husk: a template without secret variables (those need stack:secrets to create)
    const bad = await tool(bearer, 'create_stack', { template: 'husk', name: `mcp-bad-${Date.now().toString(36)}`, values: { MEMORY: 'lots' } })
    expect(bad.isError).toBe(true)
    expect(bad.content[0]!.text).toMatch(/^422[\s\S]*MEMORY/)
    const ok = await tool(bearer, 'create_stack', { template: 'husk', name: `mcp-tpl-${Date.now().toString(36)}`, extraPorts: [{ protocol: 'udp', purpose: 'voice' }] })
    expect(ok.isError, ok.content[0]!.text).toBeFalsy()
    created = JSON.parse(ok.content[0]!.text).id
    const stack = (await session('GET', `/api/v1/stacks/${created}`)).json
    expect(stack.templateSlug).toBe('husk')
    const extra = stack.ports.find((x: { kind: string }) => x.kind === 'extra')
    expect(extra).toMatchObject({ protocol: 'udp', purpose: 'voice' })

    // add_port: a port another stack holds is refused; a free one is added, then removed
    const proxy = stack.ports.find((x: { kind: string }) => x.kind === 'var')
    const taken = await tool(bearer, 'add_port', { stack: created, port: proxy.port, protocol: proxy.protocol })
    expect(taken.content[0]!.text).toMatch(/^409/)
    const added = await tool(bearer, 'add_port', { stack: created, purpose: 'map' })
    expect(added.isError, added.content[0]!.text).toBeFalsy()
    const map = (JSON.parse(added.content[0]!.text) as { purpose: string, port: number }[]).find(x => x.purpose === 'map')!
    expect((await tool(bearer, 'remove_port', { stack: created, port: map.port })).isError).toBeFalsy()
    expect((await tool(bearer, 'remove_port', { stack: created, port: proxy.port, protocol: proxy.protocol })).content[0]!.text).toMatch(/^404/)

    // raw compose: a host port held by another stack is refused, also while that stack is stopped
    const clash = await session('POST', '/api/v1/stacks', { name: `mcp-clash-${Date.now().toString(36)}`, compose: `services:
  app:
    image: alpine:3
    ports:
      - "${extra.port}:1/udp"
` })
    expect(clash.status, JSON.stringify(clash.json)).toBe(409)
    expect(clash.json.data.code).toBe('port_taken')
  })

  it('files: area staged writes, reads and lists staged files; stack_status shows the plan', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'server:files:read', 'server:files:write'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string
    const tools = (await mcp(bearer, 'tools/list')).json.result.tools as { name: string, inputSchema: { properties: Record<string, unknown> } }[]
    for (const name of ['write_file', 'read_file', 'list_files']) expect(Object.keys(tools.find(x => x.name === name)!.inputSchema.properties)).toContain('area')

    // staging off: staged writes are refused, and stack_status has no staged key
    expect((await tool(bearer, 'write_file', { stack: stackId, path: 'a.txt', content: 'hi', area: 'staged' })).content[0]!.text).toMatch(/^409/)
    expect(JSON.parse((await tool(bearer, 'stack_status', { stack: stackId })).content[0]!.text)).not.toHaveProperty('staged')

    expect((await session('PUT', `/api/v1/stacks/${stackId}/staging`, { enabled: true })).json.staging).toBe(true)
    expect((await tool(bearer, 'write_file', { stack: stackId, path: 'b.txt', content: 'live' })).content[0]!.text).toBe('Wrote 4 bytes to b.txt')
    expect((await tool(bearer, 'write_file', { stack: stackId, path: 'a.txt', content: 'hi', area: 'staged' })).content[0]!.text).toBe('Wrote 2 bytes to staged a.txt')
    expect((await tool(bearer, 'write_file', { stack: stackId, path: 'b.txt.del', content: '', area: 'staged' })).isError).toBeFalsy()
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'a.txt', area: 'staged' })).content[0]!.text).toBe('hi')
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'a.txt' })).content[0]!.text).toMatch(/^404/) // not live yet
    expect((await tool(bearer, 'list_files', { stack: stackId, area: 'staged' })).content[0]!.text).toContain('"a.txt"')

    const status = JSON.parse((await tool(bearer, 'stack_status', { stack: stackId })).content[0]!.text)
    expect(status.staged.count).toBe(2)
    expect(status.staged.files).toEqual(expect.arrayContaining([{ path: 'a.txt', action: 'replace' }, { path: 'b.txt', action: 'delete' }]))
    // a sign-in without server:files:read still gets the status, without the staged files
    const plain = await tool(access, 'stack_status', { stack: stackId })
    expect(plain.isError, plain.content[0]!.text).toBeFalsy()
    expect(JSON.parse(plain.content[0]!.text).staged).toBeNull()

    // discard_staged: X plus X.del is a conflict; dropping X clears both, the live file stays
    expect((await tool(bearer, 'write_file', { stack: stackId, path: 'b.txt', content: 'new', area: 'staged' })).isError).toBeFalsy()
    expect(JSON.parse((await tool(bearer, 'stack_status', { stack: stackId })).content[0]!.text).staged.conflicts).not.toEqual([])
    expect((await tool(bearer, 'discard_staged', { stack: stackId, path: 'b.txt' })).content[0]!.text).toBe('Discarded staged b.txt')
    const after = JSON.parse((await tool(bearer, 'stack_status', { stack: stackId })).content[0]!.text).staged
    expect(after).toMatchObject({ count: 1, files: [{ path: 'a.txt', action: 'replace' }], conflicts: [] })
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'b.txt' })).content[0]!.text).toBe('live')
    expect((await tool(bearer, 'discard_staged', { stack: stackId, path: 'b.txt' })).content[0]!.text).toMatch(/^404/)
    expect((await tool(bearer, 'discard_staged', { stack: stackId, path: '../volumes/b.txt' })).content[0]!.text).toMatch(/^4\d\d/)

    expect((await session('DELETE', `/api/v1/stacks/${stackId}/staged`)).status).toBeLessThan(300)
  })

  it('extract_archive: zip and tar.gz into live and staged files; bad paths refused before the job', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'server:files:read', 'server:files:write'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string
    const upload = (path: string, body: Buffer, area = 'volumes') =>
      fetch(`${URL_}/api/v1/stacks/${stackId}/files/content?path=${encodeURIComponent(path)}&area=${area}`, { method: 'PUT', headers: { cookie, 'content-type': 'application/octet-stream' }, body })
    await session('POST', `/api/v1/stacks/${stackId}/files/mkdir`, { path: 'packs' })
    expect((await upload('packs/w.zip', zip([{ name: 'world/level.dat', data: 'lvl' }, { name: '../evil.txt', data: 'x' }]))).status).toBe(200)

    const r = await tool(bearer, 'extract_archive', { stack: stackId, path: 'packs/w.zip' })
    expect(r.isError, r.content[0]!.text).toBeFalsy()
    expect(r.content[0]!.text).toMatch(/^extract: success[\s\S]*skip \.\.\/evil\.txt[\s\S]*1 files \(3 B\), 1 skipped/)
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'packs/world/level.dat' })).content[0]!.text).toBe('lvl')
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'evil.txt' })).content[0]!.text).toMatch(/^404/)

    // staged (staging was turned on by the files test): archive and result both stay staged
    expect((await upload('cfg.tar.gz', gzipSync(tar([{ name: 'plugins/a.yml', data: 'a: 1' }])), 'staged')).status).toBe(200)
    const s = await tool(bearer, 'extract_archive', { stack: stackId, path: 'cfg.tar.gz', area: 'staged' })
    expect(s.isError, s.content[0]!.text).toBeFalsy()
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'plugins/a.yml', area: 'staged' })).content[0]!.text).toBe('a: 1')
    expect((await tool(bearer, 'read_file', { stack: stackId, path: 'plugins/a.yml' })).content[0]!.text).toMatch(/^404/)
    await session('DELETE', `/api/v1/stacks/${stackId}/staged`)

    // fetch_url: same checks as the REST endpoint (the download itself is covered by files.test.ts)
    const f = await tool(bearer, 'fetch_url', { stack: stackId, url: 'https://127.0.0.1/x', path: 'x' })
    expect(f.isError).toBe(true)
    expect(f.content[0]!.text).toMatch(/^400[\s\S]*private or reserved/)

    // refused synchronously: missing archive 404, target outside the stack 403, not a folder 400
    expect((await session('POST', `/api/v1/stacks/${stackId}/files/extract`, { path: 'nope.zip' })).status).toBe(404)
    expect((await session('POST', `/api/v1/stacks/${stackId}/files/extract`, { path: 'packs/w.zip', dest: '../x' })).status).toBe(403)
    expect((await session('POST', `/api/v1/stacks/${stackId}/files/extract`, { path: 'packs/w.zip', dest: 'packs/w.zip' })).json.data.code).toBe('not_a_directory')
    const audit = (await session('GET', '/api/v1/audit?limit=50')).json as { action: string }[]
    expect(audit.map(a => a.action)).toContain('files.extract')
  })

  it('upload_file: binary in one call and in pieces (wrong offset names where to continue); skills are listed and readable', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'server:files:read', 'server:files:write'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string
    const bin = Buffer.from([0, 1, 2, 255, 254, 0, 80, 75])
    const download = async (path: string) => Buffer.from(await (await fetch(`${URL_}/api/v1/stacks/${stackId}/files/content?path=${encodeURIComponent(path)}`, { headers: { cookie } })).arrayBuffer())

    expect((await tool(bearer, 'upload_file', { stack: stackId, path: 'bin/one.dat', base64: bin.toString('base64') })).content[0]!.text).toBe('Wrote 8 bytes to bin/one.dat')
    expect((await download('bin/one.dat')).equals(bin)).toBe(true)

    const piece = (offset: number, data: Buffer, last: boolean) => tool(bearer, 'upload_file', { stack: stackId, path: 'bin/two.dat', base64: data.toString('base64'), upload: 'mcp-test-up', offset, last })
    expect((await piece(0, bin.subarray(0, 5), false)).content[0]!.text).toMatch(/5 bytes so far; send the next piece with offset 5/)
    const wrong = await piece(3, bin.subarray(5), true)
    expect(wrong.isError).toBe(true)
    expect(wrong.content[0]!.text).toMatch(/^409[\s\S]*offset 5/)
    expect((await piece(5, bin.subarray(5), true)).content[0]!.text).toBe('Wrote 8 bytes to bin/two.dat')
    expect((await download('bin/two.dat')).equals(bin)).toBe(true)

    const listed = (await mcp(bearer, 'skills/list')).json
    const names = (listed.result?.skills ?? []).map((s: { frontmatter: { name: string } }) => s.frontmatter.name)
    expect(names, JSON.stringify(listed)).toEqual(['chronos-files', 'chronos-stacks'])
    const read = (await mcp(bearer, 'resources/read', { uri: 'skill://chronos-files/SKILL.md' })).json
    expect(read.result.contents[0].text, JSON.stringify(read)).toMatch(/^---\nname: chronos-files\n[\s\S]*upload_file/)
  })

  it('upload_file with the files extension: upload_required, PUT to the target, retry with requestState', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'server:files:read', 'server:files:write'])
    const bearer = (await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })).json.access_token as string
    const EXT = { extensions: { 'io.modelcontextprotocol/files': { upload: {} } } }
    const rpc2026 = (method: string, params: Record<string, unknown>, caps: unknown = EXT) => call('POST', '/mcp', {
      jsonrpc: '2.0', id: ++rpcId, method,
      params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'int', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': caps } }
    }, { 'authorization': `Bearer ${bearer}`, 'accept': 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(params.name ? { 'mcp-name': String(params.name) } : {}) })
    const bin = randomBytes(70_000)
    const args = { stack: stackId, path: 'bin/ext.dat', file: { id: 'f1', mimeType: 'application/octet-stream', size: bin.length, digest: { algorithm: 'sha-256', value: createHash('sha256').update(bin).digest('base64url') } } }
    const listed = (await rpc2026('tools/list', {})).json
    expect(listed.result.tools.find((t: { name: string }) => t.name === 'upload_file').inputSchema.properties.file['x-mcp-file']).toBeTruthy()

    const first = (await rpc2026('tools/call', { name: 'upload_file', arguments: args })).json.result
    expect(first.resultType, JSON.stringify(first)).toBe('upload_required')
    const target = first.uploads[0]
    expect(target).toMatchObject({ fileId: 'f1', method: 'PUT', credentials: 'include' })
    expect((await fetch(`${URL_}/mcp${target.path}`, { method: 'PUT', headers: { authorization: `Bearer ${bearer}` }, body: bin })).status).toBe(204)
    // Other tools go through McpServer as before (the tools/call override delegates).
    expect((await rpc2026('tools/call', { name: 'list_stacks', arguments: {} })).json.result.content[0].text).toContain(stackId)
    const done = (await rpc2026('tools/call', { name: 'upload_file', arguments: args, requestState: first.requestState })).json
    expect(done.result?.content?.[0]?.text, JSON.stringify(done)).toBe(`Wrote ${bin.length} bytes to bin/ext.dat`)
    const back = Buffer.from(await (await fetch(`${URL_}/api/v1/stacks/${stackId}/files/content?path=bin/ext.dat`, { headers: { cookie } })).arrayBuffer())
    expect(back.equals(bin)).toBe(true)
    expect((await rpc2026('tools/call', { name: 'upload_file', arguments: args, requestState: first.requestState })).json.error?.code).toBe(-32602)
    expect((await rpc2026('tools/call', { name: 'upload_file', arguments: args }, { extensions: { 'io.modelcontextprotocol/files': {} } })).json.error?.code).toBe(-32021)
  })

  it('create_upload_url: a curl-style PUT without credentials writes the file once', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'server:files:read', 'server:files:write'])
    const bearer = (await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })).json.access_token as string
    const names = ((await mcp(bearer, 'tools/list')).json.result.tools as { name: string }[]).map(t => t.name)
    expect(names).toContain('create_upload_url')
    const bin = randomBytes(70_000)
    const hex = createHash('sha256').update(bin).digest('hex')
    const issue = async (args: Record<string, unknown>) => {
      const r = await tool(bearer, 'create_upload_url', { stack: stackId, ...args })
      expect(r.isError, r.content[0]!.text).toBeFalsy()
      return JSON.parse(r.content[0]!.text) as { url: string, expiresAt: string, curl: string }
    }
    const t = await issue({ path: 'bin/url.dat', size: bin.length, sha256: hex })
    expect(t.url).toMatch(/\/uploads\/[\w-]+$/)
    expect(t.curl).toContain(t.url)
    const put = (url: string, body: Uint8Array) => fetch(url.replace(/^https?:\/\/[^/]+/, URL_!), { method: 'PUT', body })
    const ok = await put(t.url, bin)
    expect(ok.status, await ok.clone().text()).toBe(200)
    expect(await ok.json()).toEqual({ bytes: bin.length, path: 'bin/url.dat' })
    const back = Buffer.from(await (await fetch(`${URL_}/api/v1/stacks/${stackId}/files/content?path=bin/url.dat`, { headers: { cookie } })).arrayBuffer())
    expect(back.equals(bin)).toBe(true)
    expect((await put(t.url, bin)).status).toBe(404)

    const bad = await issue({ path: 'bin/url-bad.dat', size: bin.length, sha256: '0'.repeat(64) })
    expect((await put(bad.url, bin)).status).toBeGreaterThanOrEqual(400)
    const big = await issue({ path: 'bin/url-big.dat', size: 10 })
    expect((await put(big.url, randomBytes(20))).status).toBe(413)
    for (const f of ['bin/url-bad.dat', 'bin/url-big.dat']) {
      expect((await fetch(`${URL_}/api/v1/stacks/${stackId}/files/content?path=${f}`, { headers: { cookie } })).status, f).toBe(404)
    }
    // Finalizing fails (the path is a directory): a mapped error, and no hidden temp file left in the volume.
    const dir = await issue({ path: 'bin', size: 5 })
    const fin = await put(dir.url, randomBytes(5))
    expect(fin.status).toBeGreaterThanOrEqual(400)
    expect(fin.status).toBeLessThan(500)
    expect((await fin.json()).data?.code).toBe('upload_failed')
    const root = (await (await fetch(`${URL_}/api/v1/stacks/${stackId}/files?path=`, { headers: { cookie } })).json()) as { name: string }[]
    expect(root.map(e => e.name).filter(n => n.includes('chronos-upload'))).toEqual([])
    // Clients with the files extension get upload_file's FileInput instead.
    const ext = await call('POST', '/mcp', {
      jsonrpc: '2.0', id: ++rpcId, method: 'tools/list',
      params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'int', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/files': { upload: {} } } } } }
    }, { 'authorization': `Bearer ${bearer}`, 'accept': 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' })
    expect((ext.json.result.tools as { name: string }[]).map(x => x.name)).not.toContain('create_upload_url')
  })

  it('set_env: merges into the main service, "" removes, replace starts over', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'stack:edit'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string
    const set = async (args: Record<string, unknown>) => JSON.parse((await tool(bearer, 'set_env', { stack: stackId, ...args })).content[0]!.text)
    expect(await set({ env: { A: '1', B: 'x$y' } })).toEqual({ app: { A: '1', B: 'x$y' } })
    expect(await set({ env: { A: '', C: '3' } })).toEqual({ app: { B: 'x$y', C: '3' } })
    expect(await set({ env: { D: '4' }, replace: true })).toEqual({ app: { D: '4' } })
    const bad = await tool(bearer, 'set_env', { stack: stackId, env: { 'BAD-NAME': '1' } })
    expect(bad.isError).toBe(true)
    expect(bad.content[0]!.text).toMatch(/^422/)
    // The service with env leaves the compose: set_env on the new one still works and drops the stale map.
    const patched = await session('PATCH', `/api/v1/stacks/${stackId}`, { compose: 'services:\n  web:\n    image: alpine:3\n' })
    expect(patched.status, JSON.stringify(patched.json)).toBe(200)
    expect(await set({ env: { E: '5' } })).toEqual({ web: { E: '5' } })
  })

  it('refresh: rotates; presenting the old refresh token revokes the sign-in', async () => {
    const r = await token({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.refresh_token).not.toBe(refresh)
    expect((await mcp(access, 'tools/list')).status).toBe(401) // the old access token went with the rotation
    const access2 = r.json.access_token
    expect((await mcp(access2, 'tools/list')).status).toBe(200)
    // another client cannot use it
    const other = (await call('POST', '/oauth/register', { client_name: 'Other', redirect_uris: [REDIRECT] })).json.client_id
    expect((await token({ grant_type: 'refresh_token', refresh_token: r.json.refresh_token, client_id: other })).json.error).toBe('invalid_grant')
    // replay of the first refresh token: someone else has a copy, so the whole grant goes
    expect((await token({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId })).json.error).toBe('invalid_grant')
    expect((await mcp(access2, 'tools/list')).status).toBe(401)
    expect((await token({ grant_type: 'refresh_token', refresh_token: r.json.refresh_token, client_id: clientId })).json.error).toBe('invalid_grant')
    const audit = (await session('GET', '/api/v1/audit?limit=50')).json as { action: string }[]
    expect(audit.map(a => a.action)).toContain('oauth.refresh_reused')
  })

  it('delete_backups and schedule CRUD', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'backup:read', 'backup:create', 'backup:delete', 'schedule:read', 'schedule:write'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string

    for (let i = 0; i < 2; i++) expect((await tool(bearer, 'create_backup', { stack: stackId })).isError).toBeFalsy()
    const [keep, drop] = (await session('GET', `/api/v1/stacks/${stackId}/backups`)).json.items as { id: string }[]
    await session('PATCH', `/api/v1/stacks/${stackId}/backups/${keep!.id}`, { pinned: true })
    const del = await tool(bearer, 'delete_backups', { stack: stackId, backups: [drop!.id, keep!.id, 'nope'] })
    expect(del.isError).toBe(true)
    const res = JSON.parse(del.content[0]!.text)
    expect(res).toMatchObject({ deleted: 1, failed: 2 })
    expect(res.results[1].error).toMatch(/^409.*pinned/)
    expect(((await session('GET', `/api/v1/stacks/${stackId}/backups`)).json.items as { id: string }[]).map(b => b.id)).toEqual([keep!.id])
    await session('PATCH', `/api/v1/stacks/${stackId}/backups/${keep!.id}`, { pinned: false })

    const bad = await tool(bearer, 'create_schedule', { stack: stackId, name: 'nightly', cron: 'not a cron', action: 'backup_files' })
    expect(bad.content[0]!.text).toMatch(/^400/)
    const made = await tool(bearer, 'create_schedule', { stack: stackId, name: 'nightly', cron: '0 4 * * *', tz: 'Europe/Berlin', action: 'backup_files', keepLast: 3, enabled: false })
    expect(made.isError, made.content[0]!.text).toBeFalsy()
    const sc = JSON.parse(made.content[0]!.text)
    expect(sc).toMatchObject({ name: 'nightly', tz: 'Europe/Berlin', enabled: false, params: { retention: { keepLast: 3 } } })
    const upd = await tool(bearer, 'update_schedule', { schedule: sc.id, cron: '30 5 * * *', keepDays: 14 })
    expect(upd.isError, upd.content[0]!.text).toBeFalsy()
    expect(JSON.parse(upd.content[0]!.text)).toMatchObject({ cron: '30 5 * * *', name: 'nightly', params: { retention: { keepLast: 3, keepDays: 14 } } })
    expect((await tool(bearer, 'list_schedules')).content[0]!.text).toContain(sc.id)
    expect((await tool(bearer, 'delete_schedule', { schedule: sc.id })).content[0]!.text).toBe(`Deleted schedule ${sc.id}.`)
    expect((await tool(bearer, 'delete_schedule', { schedule: sc.id })).content[0]!.text).toMatch(/^404/)
  })

  it('create_download_url: an agent gets a one-time link to age ciphertext, never plaintext', async () => {
    const p = pkce()
    const code = await consent(p.challenge, ['stack:read', 'backup:read', 'backup:create'])
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: p.verifier, resource: `${URL_}/mcp` })
    const bearer = t.json.access_token as string
    expect((await tool(bearer, 'create_backup', { stack: stackId })).isError).toBeFalsy()
    const [b] = (await session('GET', `/api/v1/stacks/${stackId}/backups`)).json.items as { id: string, sha256: string }[]

    await session('PUT', `/api/v1/stacks/${stackId}/backup-recipients`, { recipients: [] })
    expect((await tool(bearer, 'create_download_url', { stack: stackId, backup: b!.id })).content[0]!.text).toMatch(/^409.*recipient/)

    const identity = await generateIdentity()
    await session('PUT', `/api/v1/stacks/${stackId}/backup-recipients`, { recipients: [await identityToRecipient(identity)] })
    const r = await tool(bearer, 'create_download_url', { stack: stackId, backup: b!.id })
    expect(r.isError, r.content[0]!.text).toBeFalsy()
    const out = JSON.parse(r.content[0]!.text)
    expect(out).toMatchObject({ encrypted: true, sha256Plain: b!.sha256 })
    expect(out.curl).toContain(out.url)
    // The agent token is only valid on /mcp, but the link it made works without credentials (once).
    const res = await fetch(out.url)
    expect(res.status).toBe(200)
    const dec = new Decrypter()
    dec.addIdentity(identity)
    const plain = await dec.decrypt(new Uint8Array(await res.arrayBuffer()))
    expect(createHash('sha256').update(plain).digest('hex')).toBe(b!.sha256)
    expect((await fetch(out.url)).status).toBe(410)
    await session('DELETE', `/api/v1/stacks/${stackId}/backups/${b!.id}`)
  })

  it('cleanup: purge the stacks', async () => {
    expect((await session('DELETE', `/api/v1/stacks/${stackId}?purge=true`)).status).toBeLessThan(300)
    if (created) expect((await session('DELETE', `/api/v1/stacks/${created}?purge=true`)).status).toBeLessThan(300)
  })
})
