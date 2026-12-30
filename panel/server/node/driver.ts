import type { Readable } from 'node:stream'
import type { StagedPlan } from '../utils/staged-rules'

/**
 * Panel-to-node boundary. Everything that touches Docker or the host filesystem goes through this.
 * v1 has only LocalDriver; a remote agent later implements the same interface over HTTP/WS.
 */
export interface NodeDriver {
  ping(): Promise<NodePing>
  /** Host CPU, memory and the disk holding the data root. */
  stats(): Promise<NodeStats>
  /** Fails if the stacks directory can't be created or written (wrong owner, missing mount). */
  checkStorage(): Promise<void>
  /** Absolute stack directory on the node (bind mounts must stay inside it). */
  stackDir(slug: string): string
  /** `docker compose config --format json` on unsaved YAML (stdin). Nothing is written. */
  composeConfig(project: ComposeProject, yaml: string): Promise<{ ok: true, config: unknown } | { ok: false, error: string }>
  /** Writes DATA_ROOT/stacks/<slug>/compose.yml and the panel's chronos.override.yml (resource limits). */
  writeCompose(slug: string, yaml: string, override: string): Promise<void>
  /** Runs `docker compose <args>` for the project; output streams to onOutput. */
  compose(project: ComposeProject, args: string[], onOutput?: (chunk: string) => void): Promise<{ exitCode: number, output: string }>
  /** Follows service logs line by line until the returned stop() is called or the process exits. */
  composeLogs(project: ComposeProject, service: string, opts: { tail: number, follow: boolean, since?: Date }, onLine: (line: string) => void, onEnd: () => void): () => void
  /**
   * Creates missing bind-mount source dirs (inside the stack dir) as the panel user before any start. Never follows
   * links: a symlink on the way (or a non-directory before the last component) throws PathDenied(<source rel. to the stack dir>),
   * missing permission BindDenied(<same>).
   */
  ensureBindDirs(slug: string, sources: string[]): Promise<void>
  /** Deletes DATA_ROOT/stacks/<slug> (purge), including files owned by container uids. */
  removeStackDir(slug: string): Promise<void>
  /** All compose-managed containers on the node (any state). */
  projectContainers(): Promise<ContainerInfo[]>
  /** Host ports currently published by running containers. */
  publishedPorts(): Promise<PublishedPort[]>
  /** Sends a line to a service's stdin (console command). */
  sendInput(slug: string, service: string, text: string): Promise<void>
  /** Streams resource samples for a service until stop() is called. */
  streamStats(slug: string, service: string, onSample: (s: ContainerStats) => void, onEnd: () => void): () => void
  /** CPU counters and memory of all running compose containers, for the per-stack history. */
  containerUsage(): Promise<ContainerUsage[]>
  /** Backup files under CHRONOS_BACKUP_ROOT (default DATA_ROOT/backups); `rel` is <slug>/<file>. */
  backups: {
    /** tar.gz of volumes/ without `exclude` (relative paths). */
    files(slug: string, rel: string, exclude: string[], log: (s: string) => void, include?: string[]): Promise<BackupResult & { exclude: string[] }>
    /** Swaps volumes/ for the archive's content; `keep` paths are carried over from the current data. */
    restoreFiles(slug: string, rel: string, keep: string[], log: (s: string) => void): Promise<void>
    /** Tar of non-superuser roles plus one `pg_dump -Fc` per database, run inside the service as `user` (connected to `db`). */
    pgDump(slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void): Promise<BackupResult>
    /** Roles, then each database dropped and restored owner by owner; old single-database dumps as before. `only`: just that database, existing roles untouched. */
    pgRestore(slug: string, service: string, user: string, db: string, rel: string, log: (s: string) => void, only?: string): Promise<void>
    /** Database names in a pg backup (its manifest); null for a pre-M9 single-file dump of the main database. */
    pgDatabases(rel: string): Promise<string[] | null>
    read(rel: string): Promise<{ size: number, stream: NodeJS.ReadableStream }>
    exists(rel: string): Promise<boolean>
    sha256(rel: string): Promise<string>
    remove(rel: string): Promise<void>
  }
  /** Postgres inside a stack's service (local socket, the image's trust rule): the panel holds no database password. */
  pg: {
    /** psql script on stdin, ON_ERROR_STOP; returns stdout (-At). Errors carry psql's stderr with password literals scrubbed. */
    exec(slug: string, service: string, user: string, db: string, script: string): Promise<string>
    /**
     * One statement from a user, as a read-only role over the wire protocol (never through psql), in a READ ONLY
     * transaction that is rolled back. Throws PgQueryError; without `sql` it only checks the connection and the role.
     */
    query(slug: string, service: string, q: PgQuery): Promise<PgQueryResult>
  }
  /** Off-site copies in a restic repository (S3). Credentials reach restic only through its environment. */
  offsite: {
    init(repo: ResticRepo, log: (s: string) => void): Promise<'exists' | 'created'>
    /** Uploads <backup root>/<rel>; returns the snapshot id. */
    push(repo: ResticRepo, rel: string, tags: string[], log: (s: string) => void): Promise<string>
    /** Downloads a snapshot back to <backup root>/<rel>. */
    pull(repo: ResticRepo, snapshot: string, rel: string, log: (s: string) => void): Promise<BackupResult>
    forget(repo: ResticRepo, snapshots: string[], log: (s: string) => void): Promise<void>
  }
  /** Rendered secret files in RAM (tmpfs), bind-mounted over the originals via chronos.secrets.yml. */
  secrets: {
    /** false when CHRONOS_SECRETS_DIR / CHRONOS_SECRETS_HOST_DIR are not set. */
    configured(): boolean
    /** Host path of the stack's rendered files: the bind source in the override. */
    hostDir(slug: string): string
    /** Writes the files and folder copies (rewritten in place), drops stale ones, writes the override. */
    write(slug: string, files: RenderedSecret[], override: string): Promise<void>
    clear(slug: string): Promise<void>
  }
  /** Shared networks (Docker name chr-net-<name>): internal bridges that stacks join through their override. */
  networks: {
    /** Creates the network unless it exists. */
    ensure(dockerName: string): Promise<void>
    /** Removes it (missing = done); 'in_use' while containers are still attached. */
    remove(dockerName: string): Promise<'removed' | 'in_use'>
  }
  /** Staged files (stacks/<slug>/staged/), applied onto volumes/ while the stack is stopped. */
  staged: {
    /** Walks staged/ (skips upload temps) and checks each target in volumes/ without creating anything. */
    check(slug: string): Promise<StagedPlan>
    /** Deletes first, then renames each staged file onto its target; EXDEV falls back to copy + rename. */
    apply(slug: string, plan: StagedPlan, log: (s: string) => void): Promise<void>
    /** rm -rf staged/ (discard, stack delete). */
    clear(slug: string): Promise<void>
    /** Discards one staged file or folder at rel plus its .del marker; ENOENT if neither exists, PathDenied on escapes. */
    remove(slug: string, rel: string): Promise<void>
  }
  /** File manager, rooted at the stack's volumes/ or staged/ dir (area, default volumes). Paths are relative; escapes throw PathDenied. */
  files: {
    list(slug: string, rel: string, area?: FileArea): Promise<FileEntry[]>
    read(slug: string, rel: string, area?: FileArea): Promise<{ size: number, stream: NodeJS.ReadableStream }>
    write(slug: string, rel: string, body: ReadableStream<Uint8Array>, maxBytes: number, area?: FileArea): Promise<number>
    mkdir(slug: string, rel: string, area?: FileArea): Promise<void>
    move(slug: string, from: string, to: string, area?: FileArea): Promise<void>
    remove(slug: string, rel: string, area?: FileArea): Promise<void>
    /** Like list() for one path; a final symlink is reported, not followed. */
    stat(slug: string, rel: string, area?: FileArea): Promise<FileEntry>
    /** Random-access handle for SFTP. Writes land on close (temp file + rename). */
    open(slug: string, rel: string, mode: 'r' | 'w', maxBytes: number, area?: FileArea): Promise<FileHandle>
    /** One piece of a chunked upload (temp file next to the target, renamed over it after the last piece); returns the size so far. */
    writeChunk(slug: string, rel: string, id: string, offset: number, body: ReadableStream<Uint8Array>, last: boolean, maxBytes: number, area?: FileArea): Promise<number>
    /** Unpacks a zip, tar or tar.gz into the folder `dest` of the same area; unsafe entries and links are skipped and logged. */
    extract(slug: string, rel: string, dest: string, area: FileArea, log: (s: string) => void): Promise<ExtractResult>
    /** tar.gz of a folder in an unnamed temp file (destroy the stream to free it); links and special files are left out (`skipped`), more than maxBytes is EFBIG. */
    pack(slug: string, rel: string, area: FileArea, maxBytes: number, signal: AbortSignal): Promise<{ size: number, stream: Readable, skipped: number }>
  }
}

/** Which tree the file ops address: the live volumes/ or the staged/ copy waiting to be applied. */
export type FileArea = 'volumes' | 'staged'

export interface BackupResult {
  sizeBytes: number
  sha256: string
}

export interface FileHandle {
  read(pos: number, len: number): Promise<Buffer>
  write(pos: number, data: Buffer): Promise<void>
  /** Returns bytes written. commit=false discards a write handle (aborted upload). */
  close(commit?: boolean): Promise<number>
}

/** One entry in a stack's RAM secrets dir: a filled-in file, or a writable copy of a whole folder (flat). */
export type RenderedSecret = { name: string, writable: boolean } & ({ content: string } | { files: { name: string, content: string }[] })

export interface ExtractResult { files: number, dirs: number, bytes: number, skipped: number }

export interface FileEntry {
  name: string
  type: 'file' | 'dir' | 'symlink'
  size: number
  modifiedAt: string
}

export interface ContainerInfo {
  /** compose project, e.g. chr-<slug> */
  project: string
  name: string
  service: string
  state: string
  status: string
  health: string | null
  image: string
  ports: { host: string, published: number, target: number, protocol: string }[]
}

export interface PublishedPort {
  port: number
  protocol: string
  /** compose project label, if any */
  project: string | null
}

export interface ContainerStats {
  at: string
  cpuPercent: number
  memoryBytes: number
  memoryLimitBytes: number
  netRxBytes: number
  netTxBytes: number
}

/** One-shot sample; CPU is a cumulative counter, the percentage comes from two samples (stackUsageTick). */
export interface ContainerUsage {
  project: string
  id: string
  cpuTotal: number
  systemTotal: number
  cpus: number
  memoryBytes: number
}

export interface ComposeProject {
  slug: string
  /** Interpolation variables (decrypted). Passed as env; never written to disk. */
  vars: Record<string, string>
}

export interface NodeStats {
  cpuPercent: number
  cores: number
  memoryBytes: number
  memoryTotalBytes: number
  /** null when the data root can't be read. */
  diskBytes: number | null
  diskTotalBytes: number | null
}

export interface NodePing {
  ok: boolean
  version?: string
  apiVersion?: string
  error?: string
}

/** Thrown by drivers when a user path escapes the stack's files (traversal, absolute, symlink out). */
export class PathDenied extends Error {}

/** ensureBindDirs: the panel user may not open or create a bind source (message: the source relative to the stack dir). */
export class BindDenied extends Error {}

export interface PgQuery {
  role: string
  database: string
  sql?: string
  timeoutMs: number
  maxRows: number
  /** Limit for the rows as JSON. */
  maxBytes: number
}

export interface PgQueryResult {
  columns: string[]
  /** Values as Postgres prints them; null = SQL NULL. */
  rows: (string | null)[][]
  /** Why rows are missing, or null when the result is complete. */
  truncated: 'rows' | 'size' | null
}

/** role: the role has rights it must not have; auth: Postgres wants a password; `sqlstate` only for Postgres' own errors. */
export class PgQueryError extends Error {
  constructor(readonly kind: 'postgres' | 'role' | 'auth' | 'connect' | 'timeout', message: string, readonly sqlstate?: string) {
    super(message)
  }
}

/** restic repository settings, unsealed. */
export interface ResticRepo { repository: string, accessKeyId: string, secretAccessKey: string, password: string, region?: string | null }
