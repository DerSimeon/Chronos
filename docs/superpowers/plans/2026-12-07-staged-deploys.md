# Staged Deploys Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Files staged for a stack while its server runs are applied by Chronos itself, with the stack stopped, on the next start Chronos performs.

**Architecture:** A second file root per stack (`stacks/<slug>/staged/`) selected by a `FileArea` on every driver file op. A pure rules module turns the staged tree into a plan (replaces, deletes, conflicts); the driver checks the plan against `volumes/` while the server runs, then applies it file by file (rename) after `compose stop`. `server/utils/staged.ts` wires that into every Chronos start path under the per-stack lock. SFTP shows the area as a virtual `/.staged`, the file browser as a "Staged" switch. A template/stack `staging` switch gates all of it.

**Tech Stack:** Nuxt 4 / Nitro on Bun, Prisma, zod, vitest, ssh2 (SFTP), Nuxt UI.

**Spec:** `docs/superpowers/specs/2026-12-07-staged-deploys-design.md`

## Global Constraints

- All commands run from `panel/`. Done = `bun run typecheck && bun run lint && bun run test` green.
- Only `server/node/` may import `fs`/`child_process`/dockerode. Pure logic goes in `server/utils/*-rules.ts` style modules with table-driven unit tests.
- Every endpoint calls `loadStack`/`requireScope`; every mutation calls `audit(...)` (`test/unit/security.test.ts` enforces).
- Zod import: `import * as z from 'zod'`. Errors: `throw createError({ statusCode, statusMessage, data: { code } })`.
- Migration: `mkdir prisma/migrations/<UTC yyyymmddHHMMSS>_staging` then `bunx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script -o <dir>/migration.sql`, review, `bunx prisma migrate deploy && bunx prisma generate`.
- Every UI string through `t('area.key')`, keys in both `i18n/locales/en.json` and `de.json`; no `@` or `|` in messages. Sentence case, paths in `font-mono`, destructive actions neutral until confirm.
- Deletion marker suffix: `.del`. Upload temp files: `.<name>.chronos-<pid>-<ts>` (from `tmpName` in `server/node/local/files.ts`). Reserved top-level name in `volumes`: `.staged`. SFTP virtual folder: `/.staged`.
- Audit actions (English ids): `stack.staged.apply`, `stack.staged.discard`, `stack.staging`; file ops keep `files.*` with `area: 'staged'` in detail.
- Error codes: `staging_disabled` (409), `staged_conflict` (409), `staged_exposed` (409), `busy` (409, existing).
- Commits: conventional (`feat(staging): ...`), no Claude attribution lines.

## Review Focus

1. A file uploaded (SFTP or web) into the staging area while an apply runs stays staged for the next start; its temp file is never copied. Test in Task 2.
2. A CI restart while a backup job holds the stack returns 409 `busy` and changes nothing. Test in Task 5.
3. Restarting a non-primary service with files staged does a plain restart and leaves the staging area alone. Test in Task 5.
4. Turning staging off while files are staged is refused (409), not silently dropped. Test in Task 3.
5. A `.del` marker whose target is already gone applies cleanly (marker removed, no error); one for a folder is a conflict. Test in Task 2.

---

### Task 1: Area-aware file driver

**Files:**
- Modify: `server/node/local/files.ts` (all exported ops), `server/node/driver.ts:75-88`, `server/node/local/index.ts:51`
- Test: `test/unit/path-guard.test.ts`

**Interfaces:**
- Produces: `export type FileArea = 'volumes' | 'staged'` (in `driver.ts`); `export function stagedRoot(slug: string): string` (= `path.join(stackDir(slug), 'staged')`); every `NodeDriver.files` method gains a trailing optional `area: FileArea = 'volumes'` (`move(slug, from, to, area)`, `open(slug, rel, mode, maxBytes, area)`); `export const STAGED_DIR = '.staged'`.

- [ ] **Step 1: Write failing tests** in `path-guard.test.ts` (same temp-dir setup; `staged` root at `<base>/stacks/s/staged`):
  - `writeFile('s', 'data/plugins/a.jar', stream('x'), 100, 'staged')` creates `<base>/stacks/s/staged/data/plugins/a.jar`, not under `volumes`.
  - `listDir('s', '', 'staged')` lists `data`; `listDir('s', '../volumes', 'staged')` throws `PathDenied`.
  - In `volumes`: `makeDir('s', '.staged')`, `writeFile('s', '.staged/x', …)`, `move('s', 'data/server.properties', '.staged/p')` each throw `PathDenied`; `listDir('s', '')` does not throw if a real `.staged` exists (it's listed; hiding is SFTP's job).
  - A junction/symlink inside `staged` is refused like in `volumes`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/path-guard.test.ts`. Expected: FAIL (extra arg ignored, files land in `volumes`).
- [ ] **Step 3: Implement.** Replace `filesRoot(slug)` uses in `inParent`/`inDir`/`openFile` with `rootOf(slug, area)`; thread `area` through every export. In the `volumes` area, `pathParts(rel)[0] === STAGED_DIR` on a create/write/move-target path throws `PathDenied`. Update the `NodeDriver.files` type and the doc comment ("rooted at volumes/ or staged/").
- [ ] **Step 4: Run** the test file again. Expected: PASS. Then `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(staging): file driver gets a staged area`.

### Task 2: Staged plan rules and driver apply

**Files:**
- Create: `server/utils/staged-rules.ts`, `server/node/local/staged.ts`
- Modify: `server/node/driver.ts` (add `staged` block), `server/node/local/index.ts`
- Test: `test/unit/staged-rules.test.ts`, `test/unit/staged-apply.test.ts`

**Interfaces:**
- Consumes: `FileArea`, `stagedRoot` (Task 1).
- Produces (pure, `staged-rules.ts`):
  ```ts
  export interface StagedEntry { path: string, type: 'file' | 'dir' | 'symlink', size: number }
  export interface StagedPlan { replace: { path: string, size: number }[], remove: string[], conflicts: string[] }
  export function isUploadTemp(name: string): boolean
  export function planStaged(entries: StagedEntry[]): StagedPlan   // symlink, X + X.del both staged → conflicts
  ```
- Produces (driver, `NodeDriver.staged`):
  ```ts
  staged: {
    /** Walks staged/ (skips upload temps) and checks each target in volumes/ without creating anything. */
    check(slug: string): Promise<StagedPlan>          // conflicts filled; empty plan when staged/ is missing
    /** Deletes first, then renames each staged file onto its target; EXDEV falls back to copy + rename. */
    apply(slug: string, plan: StagedPlan, log: (s: string) => void): Promise<void>
    /** rm -rf staged/ (discard, stack delete). */
    clear(slug: string): Promise<void>
  }
  ```

- [ ] **Step 1: Write failing table test** `staged-rules.test.ts` for `planStaged`:
  - `[a.jar]` → replace `[a.jar]`; `[old.jar.del]` → remove `[old.jar]`; `[a.jar, a.jar.del]` → conflict `a.jar`; symlink entry → conflict; dirs ignored; `.a.jar.chronos-12-34` skipped (`isUploadTemp` true), `a.chronos.jar` not skipped.
- [ ] **Step 2: Write failing driver test** `staged-apply.test.ts` (temp `CHRONOS_DATA_ROOT` like `path-guard.test.ts`), each case `check` then `apply`:
  - replace existing `volumes/data/plugins/a-1.jar` mode 0664 with staged `a-1.jar` → content new, mode still 0664, staged file gone.
  - new file in a missing folder (`data/plugins/new/x.yml`) → created with parents.
  - `data/plugins/a-0.jar.del` with target present → target deleted, marker gone; with target missing → no error, marker gone.
  - `data.del` where `volumes/data` is a folder → `check` returns conflict `data`, `apply` never called.
  - staged `data/plugins` is a file while `volumes/data/plugins` is a folder → conflict.
  - a temp file `.b.jar.chronos-1-2` in staged survives apply untouched (Review Focus 1); a file written into staged after `check` but before `apply` is still there afterwards.
  - unwritable target parent (skip on win32) → conflict.
  - empty or missing `staged/` → empty plan, `apply` no-op; empty staged folders removed after apply.
- [ ] **Step 3: Run** both files. Expected: FAIL (modules missing).
- [ ] **Step 4: Implement** `planStaged` (pure) and `server/node/local/staged.ts` (walk with the same `walk`/`O_NOFOLLOW` helpers, export them from `files.ts` if needed). `check` also flags: target path component is a file, delete target is a folder, total replace size > free space (`statfs`). `apply` only touches paths in the plan; preserve target mode via `chmod` before rename; owner best-effort (`chown` errors ignored).
- [ ] **Step 5: Run** both files. Expected: PASS. `bun run typecheck`.
- [ ] **Step 6: Commit** `feat(staging): plan and apply staged files`.

### Task 3: Staging switch (template, stack, toggle)

**Files:**
- Modify: `prisma/schema.prisma` (model `Stack`), `server/utils/templates.ts:37`, `server/assets/templates/paper.yaml`, `server/assets/templates/velocity.yaml`, `server/api/v1/stacks/index.post.ts:71`, stack DTO (`toStackDto`), `docs/UPGRADING.md`
- Create: `prisma/migrations/<ts>_staging/migration.sql`, `server/api/v1/stacks/[id]/staging.put.ts`
- Test: `test/unit/templates.test.ts`, `test/int/` (existing smoke style)

**Interfaces:**
- Produces: `Stack.staging: boolean` (DB, DTO `staging`); template field `staging: boolean`; `PUT /api/v1/stacks/:id/staging` body `{ enabled: boolean }` → stack DTO; `export function assertStaging(stack: { staging: boolean }): void` in `server/utils/staged.ts` (throws 409 `staging_disabled`).

- [ ] **Step 1: Failing tests:** templates test: `paper` and `velocity` parse with `staging: true`, a template without the field parses `staging: false`. Int test: create from `paper` → `staging: true`; `PUT staging {enabled:false}` with a file staged → 409 (Review Focus 4); after `DELETE /staged` → 200 and `staging: false`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/templates.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement:** `staging Boolean @default(false)` + migration; template schema `staging: z.boolean().default(false)`; set true in both YAMLs; copy `template?.staging ?? false` on create; `staging.put.ts` with `loadStack(event, 'stack:edit')`, refuses turning off when `useNode().staged.check(slug)` plan has any replace/remove, audits `stack.staging` `{ enabled }`. UPGRADING: "Staging defaults to off for existing stacks; turn it on per stack (Configuration) where CI stages files (e.g. haven-dev, haven-prod)."
- [ ] **Step 4: Run** unit tests (int test runs in Task 6's smoke pass). Expected: PASS.
- [ ] **Step 5: Commit** `feat(staging): staging switch on templates and stacks`.

### Task 4: Keep staged/ out of containers

**Files:**
- Modify: `server/utils/compose-lint.ts:118-146`
- Test: `test/unit/compose-lint.test.ts`

**Interfaces:**
- Produces: `export function exposesStaged(stackRoot: string, source: string): boolean` (true when `source` is `stackRoot` itself or inside `stackRoot/staged`); `lintNormalizedCompose` adds an issue for such bind sources and `configs`/`secrets` `file:` sources.

- [ ] **Step 1: Failing table test:** bind `.` (= root), `./staged`, `./staged/x`, `configs.c.file: ./staged/x` → issue; `./volumes/data`, `./stagedx` → no issue. `exposesStaged` table with the same cases.
- [ ] **Step 2: Run** `bunx vitest run test/unit/compose-lint.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with `isInside` + `path.resolve`; message: `bind mount <src> would expose the stack's staged files`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(staging): compose lint keeps staged/ out of containers`.

### Task 5: Apply on Chronos starts

**Files:**
- Create: `server/utils/staged.ts`
- Modify: `server/utils/jobs.ts:5`, `server/utils/deploy.ts`, `server/utils/schedules.ts:121-127`, `server/api/v1/stacks/[id]/services/[service]/[action].post.ts`, `server/api/v1/stacks/[id].delete.ts`
- Test: `test/unit/staged-start.test.ts` (driver mocked), `test/int/`

**Interfaces:**
- Consumes: `NodeDriver.staged` (Task 2), `Stack.staging`, `assertStaging` (Task 3), `exposesStaged` (Task 4), `bindSources`.
- Produces:
  ```ts
  // jobs.ts
  export async function withStackLock<T>(stackId: string, fn: () => Promise<T>): Promise<T>   // 409 busy if held
  // staged.ts
  /** Runs `start` with staged files applied: check → compose stop → apply → renderSecretFiles → start(vars).
   *  Empty/disabled staging: renderSecretFiles → start(vars), exactly as today. Returns start's exit code. */
  export async function startWithStaged(stack: StagedStack, log: (s: string) => void,
    start: (vars: Record<string, string>) => Promise<number>): Promise<number>
  export async function hasStaged(stack: StagedStack): Promise<boolean>
  ```
  `StagedStack` = the fields `renderSecretFiles`, `composeProject` and `staging` need (intersection type like `DeployStack`).

- [ ] **Step 1: Failing unit tests** (`staged-start.test.ts`, mock `useNode` and `renderSecretFiles`, record call order):
  - staging on + plan with replace → order `check, compose stop, apply, renderSecretFiles, start`.
  - staging off or empty plan → `renderSecretFiles, start` only (no stop).
  - plan with conflicts → throws 409 `staged_conflict`, no stop, no apply (stack keeps running).
  - bind source exposing staged/ → 409 `staged_exposed`, nothing else called.
  - `apply` throws → error propagates, `start` not called (stack stays stopped).
  - `withStackLock` while `runJob` holds the stack → 409 `busy`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `staged.ts` and `withStackLock`.** Wire:
  - `deployWork`: move `renderSecretFiles` + `Object.assign(project.vars, …)` into the returned work. `up`: if any container of `chr-<slug>` is running (`projectContainers`), log `staged files wait for the next restart` when `hasStaged`, then render + up as today; else `startWithStaged(… up)`. `redeploy`: `pull`, then `startWithStaged(… up --force-recreate)`.
  - Scheduled `restart`: whole stack or `params.service === stack.primaryService` → `startWithStaged(… compose start)`; other service → today's code.
  - Service endpoint: `start`/`restart` of `stack.primaryService` with `hasStaged` → `withStackLock(stack.id, () => startWithStaged(…, compose start))`, apply lines collected into `output`; everything else unchanged (no lock).
  - Stack delete: `await node.staged.clear(stack.slug)` always.
  - Restore: no change (never applies).
- [ ] **Step 4: Int tests** (`test/int/`, against a running panel, `paper`-like small template or `husk` with staging toggled on): stage `x.txt` → `POST services/<primary>/restart` → file live in `volumes`, `GET /staged` count 0; restart a non-primary service with a file staged → still staged (Review Focus 3); `up` on running stack → still staged; start a backup job then restart → 409 (Review Focus 2).
- [ ] **Step 5: Run** unit + int (`CHRONOS_SMOKE_URL=… bunx vitest run test/int`). Expected: PASS.
- [ ] **Step 6: Commit** `feat(staging): apply staged files on Chronos starts`.

### Task 6: Staged area over the REST API

**Files:**
- Modify: `server/api/v1/stacks/[id]/files.get.ts`, `files.delete.ts`, `files/content.get.ts`, `files/content.put.ts`, `files/mkdir.post.ts`, `files/move.post.ts`, `docs/PLAN.md` §4
- Create: `server/api/v1/stacks/[id]/staged.get.ts`, `server/api/v1/stacks/[id]/staged.delete.ts`
- Test: `test/unit/security.test.ts` (passes unchanged), `test/int/`

**Interfaces:**
- Consumes: `FileArea`, `NodeDriver.staged`, `assertStaging`.
- Produces: `area: z.enum(['volumes', 'staged']).default('volumes')` in query (`list`, `content` get/put, `delete`) and body (`mkdir`, `move`); `GET /staged` → `{ count: number, files: { path: string, action: 'replace' | 'delete' }[] }` (`server:files:read`); `DELETE /staged` → 204 (`server:files:write`, audit `stack.staged.discard`).

- [ ] **Step 1: Failing int tests:** `PUT files/content?area=staged&path=data/a.txt` → `GET /staged` shows `{ path: 'data/a.txt', action: 'replace' }`; `area=staged` on a stack with staging off → 409 `staging_disabled`; `DELETE /staged` → count 0; `PUT files/content?path=.staged/x` (volumes) → 403 `path_denied`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**: `area !== 'volumes'` → `assertStaging(stack)`; pass `area` to the driver; add `area` to audit detail when staged. `GET /staged` maps `check()` (replace → `replace`, remove → `delete`).
- [ ] **Step 4: Run** `bun run test` + int. Expected: PASS. Update PLAN §4 with the area param and both endpoints.
- [ ] **Step 5: Commit** `feat(staging): staged area in the files API`.

### Task 7: SFTP `/.staged`

**Files:**
- Modify: `server/sftp/server.ts` (path mapping in `serveSftp`), `server/utils/sftp-auth.ts:67` (`toRel` stays; add the mapper next to it)
- Test: `test/unit/sftp-auth.test.ts`

**Interfaces:**
- Produces: `export function sftpTarget(p: string, staging: boolean): { area: FileArea, rel: string } | 'staged-root'` — `/.staged` → `'staged-root'`, `/.staged/a/b` → `{ area: 'staged', rel: 'a/b' }`, anything else → `{ area: 'volumes', rel: toRel(p) }`; with `staging=false`, `/.staged…` maps to volumes (and so is denied by Task 1's reserved name).

- [ ] **Step 1: Failing table test** for `sftpTarget` (the cases above, `../` normalisation via `toRel`, `/.stagedx` → volumes).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**: every handler resolves with `sftpTarget`; `STAT`/`LSTAT` of `'staged-root'` answers synthetic dir attrs (mode `0o40755`); root `READDIR` appends a `.staged` dir entry when staging is on and drops a real `volumes/.staged`; `RENAME` across areas → `STATUS_CODE.FAILURE` "Cannot move between live and staged files"; audit detail gets `area: 'staged'`. `s.stack` must carry `staging` (load it in `sftpLogin`).
- [ ] **Step 4: Run** unit tests; manual: `sftp -P <port> <user>.<slug>@localhost`, `put a.jar .staged/data/plugins/`, `ls .staged/data/plugins`. Expected: PASS / file listed.
- [ ] **Step 5: Commit** `feat(staging): staged files over SFTP`.

### Task 8: File browser and stack toggle UI

**Files:**
- Modify: `app/components/FileManager.vue`, stack Configuration tab in `app/pages/stacks/[id].vue` (next to `ResourcesPanel`), `i18n/locales/en.json`, `i18n/locales/de.json`
- Test: `test/unit/i18n.test.ts` (parity), `test/e2e/` (one spec)

**Interfaces:**
- Consumes: Task 3 DTO `staging` + `PUT /staging`, Task 6 `area` + `/staged` endpoints.

- [ ] **Step 1: Failing e2e** `test/e2e/staging.spec.ts`: open a stack with staging on → Files → switch "Staged" → upload `a.txt` → row visible, switch label shows `Staged (1)` → "Discard all" → confirm → count 0.
- [ ] **Step 2: Implement:** `area` ref in `FileManager.vue` passed to every `$fetch` (query or body as Task 6); `UTabs`/segmented switch `Live files | Staged (n)` shown only when `stack.staging`; in staged view, `*.del` rows show the target name with a `deleted` badge; live-file row action "Mark for deletion" → `PUT content?area=staged&path=<path>.del` with empty body; "Discard all" neutral button + confirm dialog → `DELETE /staged`; note text "Applied on the next start through Chronos."; a real `volumes/.staged` (created by a container) shows in the live view with a warning badge. Stack Configuration: a `USwitch` "Staged deploys" bound to `PUT /staging`, showing the 409 message on refusal. Keys under `files.staged.*` and `stack.staging.*` in both locales.
- [ ] **Step 3: Run** `bun run test` and `CHRONOS_E2E_URL=… CHRONOS_E2E_PASSWORD=… bun run test:e2e test/e2e/staging.spec.ts`. Expected: PASS.
- [ ] **Step 4: Commit** `feat(staging): staged files in the file browser`.

### Task 9: Haven CI on Chronos (Haven repo, after the Chronos release)

**Files:**
- Create: `F:/Development 2026/Haven-Bay/Haven/.github/chronos-deploy.sh`
- Modify: `Haven/.github/workflows/deploy.yml` (deploy step + setup comment), delete `Haven/.github/pelican-deploy.sh`

**Interfaces:**
- Consumes: `GET files?path=data/plugins`, `GET files?area=staged&path=data/plugins`, `PUT files/content?area=staged`, `DELETE files?area=staged`, `POST services/<primary>/restart`. Env: `CHRONOS_URL`, `STACK`, `TOKEN`, `TARGET`, `RESTART`, `DRY_RUN`.

- [ ] **Step 1:** Port `pelican-deploy.sh` rule for rule (installed only via `<name>-<digit>…jar` match, `dev_only=" rp-dreh "` skipped on prod, stale staged versions and their `.del` deleted first, `.del` for each replaced version, restart only if something staged and `RESTART=true`). Keep its output lines (`stage`, `skip`, `same`).
- [ ] **Step 2:** Workflow: vars `CHRONOS_URL`, `CHRONOS_DEV_STACK`, `CHRONOS_PROD_STACK`; secrets `CHRONOS_DEV_TOKEN`, `CHRONOS_PROD_TOKEN` (service-account tokens limited to the one stack: `server:files:read`, `server:files:write`, `server:power`). Update the header comment.
- [ ] **Step 3:** `DRY_RUN=true` against haven-dev: lists `stage`/`same` lines, changes nothing (`GET /staged` count 0). Then a real `/approve dev` on a test build: job log shows `replace data/plugins/…`, server comes back up.
- [ ] **Step 4:** Delete `volumes/data/__STAGING__/` on haven-dev. Commit in the Haven repo `ci: deploy through Chronos staged files`.
