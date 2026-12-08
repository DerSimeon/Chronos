# Pre-signed upload URLs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents without the MCP files extension upload large files with `curl -T` to a single-use URL.

**Architecture:** `create_upload_url` issues a pending upload holding the caller's bearer (memory only); `PUT /uploads/<id>` streams the body through the existing `files/chunk` path with that bearer, checks size/sha256, finalizes. The streaming code of `/mcp/uploads/<id>` becomes a shared helper.

**Tech Stack:** Nitro on Bun, @modelcontextprotocol/server, zod, vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-upload-urls-design.md`

## Global Constraints

- Every byte goes through `PUT /api/v1/stacks/:id/files/chunk` with the issuing bearer and `MCP_INTERNAL_HEADER`/`MCP_IP_HEADER`.
- The bearer never reaches a log, an audit detail, an error message or disk.
- URL targets: single use, `TARGET_TTL_MS` (15 min), at most `size` bytes, removed from the pending map after the PUT either way.
- `create_upload_url` is registered only when the request did not declare `io.modelcontextprotocol/files`.
- sha256 argument: 64 lowercase hex chars (what `sha256sum` prints).

## Review Focus

- A URL target PUT through `/mcp/uploads/<id>` (or an extension target through `/uploads/<id>`): must be 404, not a write. Pinned in Task 1 unit test.
- Second PUT to the same URL: 404 (entry removed). Pinned in Task 2 int test.
- Body larger than `size`, or digest mismatch: no file at `path`, temp file deleted. Pinned in Task 2 int test.
- Token revoked between issue and PUT: `files/chunk` answers 401, the route answers 4xx and leaves nothing. Covered by forwarding; not separately tested (ruling at review).
- Expired target: 404. Pinned in Task 1 unit test.

---

### Task 1: URL targets in the pending map

**Files:**
- Modify: `panel/server/utils/mcp-files.ts`
- Test: `panel/test/unit/mcp-files.test.ts`

**Interfaces:**
- Produces:
  - `PendingUpload.bearer?: string`, `PendingUpload.sha256Hex?: string`
  - `claimTarget(id: string, principal: string | null, now?: number): PendingUpload | 'missing' | 'forbidden' | 'used'` — `principal === null` = URL route: only targets with `bearer`; a string = extension route: only targets without `bearer` (a URL target answers `'missing'`).
  - `dropUpload(id: string): void`

- [ ] **Step 1: Failing tests** `describe('URL targets', …)`: `claimTarget(urlId, null)` returns the record; `claimTarget(urlId, 'p1')` → `'missing'`; `claimTarget(extId, null)` → `'missing'`; after `TARGET_TTL_MS + 1` → `'missing'`; second claim → `'used'`; after `dropUpload(urlId)` → `'missing'`.
- [ ] **Step 2:** `cd panel && bunx vitest run test/unit/mcp-files.test.ts` → FAIL.
- [ ] **Step 3:** Implement in `mcp-files.ts`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** `git commit -m "feat(mcp): upload targets for pre-signed URLs"`

### Task 2: Shared receiver, URL route, MCP tool

**Files:**
- Create: `panel/server/utils/upload-target.ts` — `receiveUpload(event: H3Event, id: string, u: PendingUpload, bearer: string): Promise<{ bytes: number, sha256: Buffer }>` (stream with size cap + sha256 into `files/chunk` `last: '0'`; on error deletes the temp file and throws the mapped 4xx; moved from `routes/mcp/uploads/[id].put.ts`)
- Modify: `panel/server/routes/mcp/uploads/[id].put.ts` (use `receiveUpload`; behaviour unchanged)
- Create: `panel/server/routes/uploads/[id].put.ts` — `claimTarget(id, null)`; `receiveUpload`; check `sha256Hex` against the hex digest; finalize with `files/chunk` `offset = size, last = '1'`, empty body; `dropUpload(id)` in `finally`; `audit(event, { action: 'mcp.upload', resourceType: 'stack', resourceId, detail: { path, bytes, via: 'url' } })`; answers `{ bytes, path }`
- Modify: `panel/server/routes/mcp.ts` — `if (!files) server.registerTool('create_upload_url', …)` with `{ stack, path, area, size: z.number().int().min(1).max(FILE_MAX), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional() }`, annotations `additive`; issues with `bearer` = the request's token; answers JSON `{ url: publicUrl()/uploads/<id>, expiresAt, curl: "curl -fsS -T <local file> '<url>'" }`. `mcpServer` gets the bearer as a parameter.
- Modify: `panel/test/unit/security.test.ts` — `routes/uploads/[id].put.ts` in `PUBLIC` with comment "capability URL; files/chunk checks the issuing token".
- Modify: `panel/server/assets/skills/chronos-files/SKILL.md` (local file over 8 MiB, no files extension: `create_upload_url` + run the curl line), `docs/PLAN.md` §4 (route row near line 117, tool row near line 309)
- Test: `panel/test/int/mcp.test.ts`

- [ ] **Step 1: Failing int test** `it('create_upload_url: curl-style PUT writes the file once', …)`: legacy client (no extension) lists `create_upload_url`; call with 70 000 random bytes and their hex sha256 → `url`; `fetch(url, { method: 'PUT', body })` with **no** authorization → 200 `{ bytes: 70000 }`; read back equals; same PUT again → 404; a second URL with a wrong sha256 → 4xx and the file at its path does not exist; a URL with `size: 10` and a 20-byte body → 413, nothing written. Extension client's `tools/list` has no `create_upload_url`.
- [ ] **Step 2:** `CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=… bun --bun vitest run test/int/mcp.test.ts` → the new test FAILS, others pass.
- [ ] **Step 3:** Implement the files above.
- [ ] **Step 4:** Same command → 16/16; `bun run typecheck && bun run lint && bun run test` green.
- [ ] **Step 5:** `git commit -m "feat(mcp): pre-signed upload URLs for clients without the files extension"`
