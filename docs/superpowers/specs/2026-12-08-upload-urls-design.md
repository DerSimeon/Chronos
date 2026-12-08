# Pre-signed upload URLs for agents

**Why:** MCP clients without the files extension (Claude Code today) only get the base64 `upload_file`, so a
17 MB jar would pass through the model as ~23M characters. A short-lived URL lets the agent `curl -T` the file
from its shell; the bytes never touch the model. Temporary: removed once Claude Code supports the extension.

## Goals
- MCP tool `create_upload_url {stack, path, area, size, sha256?}` → `{url, expiresAt, curl}`.
- `PUT <public url>/uploads/<id>` with the raw bytes writes the file in one step and answers `{bytes, path}`.

## Non-goals
- Download URLs (decided: upload only).
- Multiple panel processes (pending uploads stay in-process, as today).

## Anti-goals
- A second write path or second set of access rules: every byte goes through `files/chunk`.
- Tokens on disk or in logs.

## Approaches
- **B (chosen):** the pending upload keeps the agent's bearer in memory (≤ 15 min, single use); the URL route
  forwards it to `files/chunk` like `/mcp/uploads/<id>` does. Scope, stack access, path guard, revocation and audit
  stay in one place.
- A (rejected): the route loads the token from the DB and writes via `useNode().files` itself — duplicates the
  checks `files/chunk` already does.

## Design
- `PendingUpload` gains `bearer?: string`. Targets with a bearer are URL targets: claimable only by the URL route
  (no principal; the 128-bit id is the credential), never by `/mcp/uploads`; extension targets the other way round.
- The streaming body of `/mcp/uploads/<id>` moves into a shared helper both routes call; the URL route then checks
  size and sha256 (if given) and finalizes the chunk (`offset = size, last = 1`), or deletes the temp file.
  The pending entry is removed after the write either way (single use).
- Listed only for clients without the files extension. Audit `mcp.upload` with `via: 'url'`.
- `security.test.ts`: the route joins the documented public set (capability URL, access checked by `files/chunk`).
- Skill doc `chronos-files` and PLAN §4 updated.

Left to the builder: exact wording, response status (200 with JSON).
