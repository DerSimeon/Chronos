# Staged deploys

Status: approved design (2026-12-07). Next: implementation plan.

## Intent

Haven Bay deploys plugin jars from CI. Swapping a jar while a Minecraft server runs breaks the server, so the
old Pelican setup staged files in `__STAGING__/` (with `<file>.del` markers) and a startup-command script,
`apply-staging.sh`, applied them before Java started. haven-dev and haven-prod now run on Chronos, which has
no such step, so CI deploys can't reach them. Chronos should do this natively: files are staged while the server runs and
Chronos applies them itself right before it starts the stack's containers.

## Goals

- A per-stack staging area that clients can write to while the server runs, without touching live files.
- Chronos applies staged files (replace + delete) before every start it performs: up, redeploy, service
  start/restart and scheduled restart (a restore never applies: it is a rollback).
- The staging area is visible and writable over SFTP and in the UI file browser.
- Haven's CI (`Haven/.github/pelican-deploy.sh`) can be replaced by a short script against the Chronos API;
  its approval flow (`/approve dev`, `/approve prod`) stays.

## Non-goals

- Applying on restarts Chronos doesn't perform: Docker's `restart: unless-stopped` after a crash, or `/restart`
  / `/stop` in game. Those keep the old files (decided by the user).
- Plugin knowledge in Chronos (matching `name-version.jar`, release history, rollback). Haven's rules ("only
  update installed plugins", "rp-dreh never on prod") stay in the CI script.
- Applying while the server runs, or hot reload.

## Anti-goals

- Staged files changing live files at any time other than a Chronos-initiated start.
- The server (container) or its plugins being able to read or write the staging area.
- A second, weaker file path: staging must go through the same `pathGuard` / no-symlink / `fileOp` rules as
  live files.

## Approaches considered

- **A. Chronos-managed staging area per stack (chosen).** `stacks/<slug>/staged/` beside `volumes/`, mirrors
  its layout, exposed through the existing file API, SFTP and browser; applied by Chronos. General (jars,
  configs, sounds), the container can't see it, and the Haven-specific rules stay in CI. Cost: an extra root in
  the file driver and a handful of API/UI changes.
- B. Plugin-aware releases API (Chronos matches jars against `plugins/`, keeps history, rollback). Rejected:
  bakes Minecraft rules into a general panel, more to build, and CI already has the rules.
- C. Keep `__STAGING__/` inside `volumes/` and have Chronos apply it. Rejected: Chronos would have to guess the
  data folder per template, and the server and SFTP users could write into the staging area.

## Design

### Switch: templates and stacks

- Template spec (`server/utils/templates.ts`) gets `staging: z.boolean().default(false)`, next to `console`.
  On in `paper.yaml` and `velocity.yaml` (plugin servers); off everywhere else.
- `Stack.staging Boolean @default(false)` (migration), copied from the template on create. Raw-compose
  stacks start with it off.
- Toggle per stack in its settings (scope `stack:edit`, audited `stack.staging`), so a stack can differ from
  its template's default.
- Off means: no `.staged` folder in SFTP or the file browser, `?area=staged` and `/staged` endpoints answer
  409 `staging_disabled`, and starts never apply. Turning it off while files are staged is refused until
  they're discarded (no silent loss, no forgotten files that go live when it's turned back on).

### Storage

- Host path: `DATA_ROOT/stacks/<slug>/staged/`. Same relative layout as `volumes/` (e.g.
  `staged/data/plugins/rp-time-0.9.0.jar` replaces `volumes/data/plugins/rp-time-0.9.0.jar`).
- Deletion marker: an empty `<path>.del` in the staging area means "delete the regular file `<path>` from
  `volumes/`". Markers never delete folders (the driver's `remove` is recursive, so `data.del` would otherwise
  wipe the world). Same convention over the API, SFTP and the browser. Known limit: a real file whose name ends
  in `.del` cannot be staged.
- Never reachable from a container:
  - New lint rule (`compose-lint.ts`): bind sources and `configs`/`secrets` `file:` sources that are the stack
    dir itself or lie under `staged/` are refused (table-driven unit test). `stack.unsafe` stacks skip the
    linter as usual.
  - Apply-time guard for existing stacks and unsafe ones: before applying, check the stack's bind sources
    (`bindSources`, as `deployWork` already computes) and refuse to apply if any covers `staged/`.
- Backups of `volumes/` don't include it. Deleting a stack always removes `staged/`, also without purge
  (otherwise a new stack with the same slug would apply the old files on its first `up`).

### File driver (`server/node/local/files.ts`, `NodeDriver.files`)

- Add an area to the file operations: `'volumes' | 'staged'` (default `'volumes'`), selecting the root
  (`filesRoot` vs `stagedRoot`). All existing guarantees (`pathParts`, `walk` with `O_NOFOLLOW`, size cap)
  apply to both roots unchanged.
- Reserve the top-level name `.staged` in the `volumes` area: creating, moving to, or uploading to a path whose
  first component is `.staged` is denied. A container can still create `volumes/.staged` itself; the
  `volumes` listing hides it in SFTP (the virtual folder wins) and the file browser shows it flagged.
- Apply helper, in two phases:
  1. **Check (stack still running):** walk the staged tree (symlinks refused) and collect replaces and deletes,
     skipping in-flight upload temp files (`.<name>.chronos-*`). For each target, walk to its parent folder in
     `volumes/` without creating anything and check: no file/folder conflict, parent writable, delete targets
     are regular files, `X` and `X.del` not both staged, total size fits the free space. Any problem aborts the
     whole start with the stack still running.
  2. **Apply (stack stopped):** deletes first, then replaces. Each replace renames the staged file onto its
     target (same filesystem: atomic, no extra space), falling back to copy + rename on `EXDEV`. The new file
     takes the mode (and, where the panel may, the owner) of the file it replaces. Each marker is unlinked
     after its delete. Files are moved one by one; the tree is never wiped, so a file uploaded during the apply
     stays staged for the next start. Empty staged folders are removed at the end.

### Apply (`server/utils/staged.ts`)

- `applyStaged(stack, log?)`: no-op when staging is off or the area is empty. Otherwise check, then apply;
  logs one line per file (`replace data/plugins/x.jar`, `delete data/plugins/y.jar`) and writes one audit entry
  `stack.staged.apply` with the paths.
- **Rule: files change only while the stack's containers are stopped.** When the staging area is empty, every
  path below behaves exactly as today. With staged files:
  - Order: check → `compose stop` (whenever any container exists; a manual stop also keeps Docker's
    `unless-stopped` policy from restarting a crashed container mid-apply) → apply → `renderSecretFiles` →
    start. Secret files and secret folder copies are built from the applied `volumes/`.
  - **Restart** (service endpoint and scheduled `restart`): the order above, ending in `compose start`
    instead of `compose restart`.
  - **Start** (service endpoint): the order above.
  - **Redeploy**: `pull` → the order above → `up --force-recreate`. In `deployWork` the render (and
    `Object.assign(project.vars, …)`) moves from the setup step into the job work, after the apply.
  - **Up**: if any of the stack's containers is running, the apply is skipped and the log says "staged files
    wait for the next restart". Otherwise the order above, then `up`.
  - **Restore**: does not apply. A restore is a rollback; the staged files wait for the next start.
  - Not in `server/plugins/secrets.ts` (boot refill): that only restarts containers whose start failed.
- **Single-service actions:** the staged area targets the shared `volumes/`, so a start/restart of one service
  applies only when it is the stack's `primaryService`, and then stops/starts the whole stack. Any other
  service ignores the staging area. Stacks without a `primaryService` apply only through up, redeploy and
  whole-stack scheduled restarts.
- **Locking:** export a `withStackLock` helper from `server/utils/jobs.ts` (same `busy` set as `runJob`). The
  service endpoint stays synchronous (`{ ok, output }`) and takes the lock only for start/restart of the
  primary service with a non-empty staging area (409 `busy` while a backup or other job runs); stop/kill and
  everything else stay lock-free as today. Apply log lines go into `output`. Job paths already hold the lock.
- **Failure:** a failed check aborts with the stack still running and nothing changed. A failure during the
  apply phase (rare after the check: disk error, a race with the container's own files) leaves the stack
  stopped, the applied files applied and the rest staged; the log says which. The next start retries.

### API

- Existing file endpoints take the area (default `volumes`): `?area=staged` on `files.get` (list),
  `files/content.get`, `files/content.put`, `files.delete`; `area` in the body of `files/mkdir.post` and
  `files/move.post` (both paths in the same area). Same scopes as today (`server:files:read` /
  `server:files:write`). Audit detail gets `area: 'staged'`.
- `GET /api/v1/stacks/:id/staged`: `{ count, files: [{ path, action: 'replace' | 'delete' }] }`, from the same
  walk the apply uses. Feeds the UI badge and CI. Scope `server:files:read`.
- `DELETE /api/v1/stacks/:id/staged`: discard everything. Scope `server:files:write`, audited
  `stack.staged.discard`.
- MCP: no new tool now; staging goes through the REST API (CI) or SFTP.
- PLAN §4 updated with these endpoints.

### SFTP (`server/sftp/server.ts`)

- The root listing shows a virtual directory `.staged` next to the real top-level entries; the server
  synthesizes its attributes (stat of an area root is otherwise `PathDenied`). Paths under `/.staged/...` map
  to the `staged` area; everything else to `volumes` as today. Hidden when staging is off.
- Same access rules (`sftpAccess`), same audit with `via: 'sftp'` and `area: 'staged'`. Renaming across the two
  areas is refused.

### UI (`app/components/FileManager.vue`)

- A switch above the list: `Live files | Staged (n)` (n from `GET /staged`), only when staging is on. The
  staged view is the same browser on the `staged` area: upload, mkdir, delete, download. `.del` markers show as
  the target name with a `deleted` tag (name parsing only, no extra stat per row).
- "Mark for deletion" on a live file creates its marker. "Discard all" calls `DELETE /staged` (neutral until
  confirm). A short note: "Applied on the next start through Chronos."
- i18n keys in `en` and `de`.

### Haven CI (separate repo, after the Chronos release)

- `Haven/.github/chronos-deploy.sh` replaces `pelican-deploy.sh`: list `data/plugins` (live) and the staged
  area, apply the same rules (installed only, dev-only skip on prod, clear stale staged versions), upload jars
  with `PUT files/content?area=staged`, write `.del` markers, then `POST services/<primary>/restart` when
  `RESTART=true`.
- Workflow settings: `CHRONOS_URL`, `CHRONOS_DEV_STACK` / `CHRONOS_PROD_STACK` (variables),
  `CHRONOS_DEV_TOKEN` / `CHRONOS_PROD_TOKEN` (secrets, service-account tokens limited to the one stack with
  `server:files:read`, `server:files:write` and `server:power`).
- Startup command of haven-dev/haven-prod stays without `apply-staging.sh`; the copied
  `volumes/data/__STAGING__/` on haven-dev can be deleted once the new path works. `docs/UPGRADING.md`: turn
  staging on for existing stacks that should have it (the column defaults to off).

## Tests

- Unit (table-driven): staged path mapping and `.del` parsing; `.staged` reserved in `volumes`; check phase
  (conflicts, `X` + `X.del`, folder marker refused, unwritable parent, symlink in staged, temp files skipped);
  apply on a temp tree (replace keeps mode, new, delete, missing delete target, nested dirs, upload during apply
  stays staged, empty no-op).
- Unit: lint rule (bind `.`, `./staged`, `./staged/x`, `configs.file: ./staged/x` refused; `./volumes/x`
  allowed; unsafe skips) and the apply-time bind guard.
- `test/unit/security.test.ts` keeps passing (new handlers call `loadStack` / `audit`).
- Integration: stage a file through the API, restart the primary service, file is live and staging is empty;
  restart with an empty staging area runs a plain restart; `up` on a running stack leaves staging untouched;
  restart while a backup job runs returns 409; a failing check leaves the stack running.

## Calls made while writing (check these)

- Restart with staged files = check, stop, apply, render secrets, start (not `compose restart`).
- `up` on a running stack skips the apply; restore never applies.
- Only the primary service's start/restart applies, and then it stops/starts the whole stack.
- The service endpoint stays synchronous and takes the stack lock only when it will apply.
- A failed check keeps the stack running; a failure mid-apply leaves it stopped.
- Markers delete files only, never folders.
- New lint rule plus an apply-time guard against containers seeing `staged/`; unsafe stacks exempt from lint
  but not from the guard.
- Deleting a stack always removes `staged/`.
- Staging switch: template default (`paper`, `velocity` on) plus a per-stack toggle; turning it off with
  files staged is refused until they're discarded.

## Left to the builder

- Exact function and type names, how `area` threads through `NodeDriver.files`.
- Whether owner preservation needs a privileged helper or is best-effort (mode always preserved).
- UI details within the Option D rules (`DeckPanel`/`card`, sentence case, `font-mono` for paths).
