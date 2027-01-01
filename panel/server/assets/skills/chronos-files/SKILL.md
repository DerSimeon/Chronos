---
name: chronos-files
description: Working with a Chronos stack's files over MCP - reading and editing configs, uploading binaries (zip, jar) in pieces, downloading URLs, extracting archives, and staging changes that apply on the next restart, including deleting whole folders. Use for any file change on a Chronos server.
---

# Files in a Chronos stack

Paths are relative to the stack's `volumes/` folder (`data/server.properties`, `data/plugins/x.jar`). Links are never
followed, `..` is refused, and the reserved `.staged` name can't be written.

## Read and edit text

- `list_files` (path `""` = the top) and `read_file` (text, up to 256 KiB; binaries show as a size).
- `write_file` creates or replaces a text file (up to 1 MiB). Configs usually need a restart of the service.

## Binary files and large files

Pick the cheapest way in:

1. **On the internet** (plugin jar, modpack, world zip from a release page): `fetch_url` with the https URL and the
   target path. Up to 2 GiB, no tokens spent on the content. Only public hosts.
2. **You have the bytes** (small generated file, an image): `upload_file` with base64, up to 8 MiB per call.
3. **A file on your machine and a shell** (jar, zip, world; any size up to 2 GiB): `create_upload_url` with `path`,
   the exact `size` (`wc -c`) and `sha256` (`sha256sum`), then run the returned `curl -T <file> '<url>'`. The bytes
   skip your context; the answer is `{"bytes", "path"}`. One use, 15 minutes; don't show the URL to anyone.
4. **Bigger than 8 MiB, no shell**: `upload_file` in pieces. Pick an upload id (e.g. a UUID), send
   `offset: 0, last: false`, then each next piece with `offset` = bytes sent so far, the final one with `last: true`.
   The file appears only after the last piece. If a piece fails, the answer names the offset to continue from.
   Base64 costs context: past a few pieces, ask the user to upload in the web UI or over SFTP instead.

If your client supports the MCP files extension, `upload_file` instead takes a `file` argument (a file the user picked,
up to 2 GiB) next to `stack`, `path` and `area`; the client sends the bytes itself, outside your context.

## Copy a folder to your machine

`create_folder_download_url` (stack, `path` of the folder, `area`) returns a `curl` line for your shell. The URL works
once, for 15 minutes. Chronos packs the folder to a tar.gz when the URL is fetched, so nothing arrives for up to 80 s.

- The archive is not encrypted and can hold player data or passwords. Take the smallest folder that does the job (for
  a map `.../dimensions/<ns>/<world>`, not all of `data`) and don't show the URL to anyone.
- 409 `busy`: a backup or other job is running. The URL is used up; wait and create a new one.
- 413: over 10 GiB, or too slow to pack. Take a subfolder.
- 409 naming a console command: world saving may still be off. Run that command with `console_command` right away.

Backups leave the server only as age-encrypted copies through `create_download_url` (see chronos-stacks).

## Archives

`extract_archive` unpacks a zip, tar or tar.gz into a folder (default: the archive's own folder), replacing files with
the same names and keeping the rest. Entries that would leave the folder, links and `.staged` are skipped and listed.
Typical: `fetch_url` → `extract_archive` → delete the archive if not needed.

## Staging: changes for the next start

With staging on for a stack (`stack_status` shows staged files), use `area: "staged"` on `write_file`, `upload_file`,
`fetch_url`, `extract_archive`, `list_files` and `read_file`. Staged files wait and replace the live ones on the next
start through Chronos (`deploy redeploy`, restart of the primary service, a scheduled restart; `deploy up` only when the
stack is stopped: on a running stack it leaves them waiting). Use it for anything a
running server must not see change: plugin jars, worlds, mod folders.

- **Delete on next start**: write an empty file `<path>.del` in staged. It deletes the live file, or the whole live
  folder with everything in it.
- **Swap a folder for a fresh one**: stage `world.del` plus the new `world/...` files. Deletes run before staged files are
  placed, so the result is exactly the new folder.
- Don't stage both `x.jar` and `x.jar.del`: that is a conflict and blocks the start. `stack_status` lists conflicts;
  fix them before restarting. `discard_staged` with `path: "x.jar"` drops the staged file and its marker (the live
  file stays), then stage again what you meant.
- Without staging, writes go live at once: stop the service first if it would read a half-changed folder.
