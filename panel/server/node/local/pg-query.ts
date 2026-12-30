import { PassThrough, type Duplex } from 'node:stream'
import type Docker from 'dockerode'
// Not 'pg-protocol': Nitro inlines that ESM wrapper but leaves its relative import of dist/ broken in the build.
import { parse, serialize, type DatabaseError } from 'pg-protocol/dist/index.js'
import { PgQueryError, type PgQuery, type PgQueryResult } from '../driver'
import { queryRoleIssue, queryRoleSchema, queryRoleSql } from '../../utils/pg-sql'
import { findContainer } from './containers'

/**
 * Pipes the exec's stdin/stdout to Postgres on the container's own loopback, which the image trusts (like the socket
 * psql uses): no password, no published port, no shared network. Fixed argv: nothing from the caller is in it.
 *
 * It must stay a single process (no shell, no `timeout`, nothing that forks): Postgres is PID 1 in this container, so
 * an orphan becomes its child, and one that dies from a signal looks like a crashed backend. Postgres then drops every
 * connection and restarts ("untracked child process was terminated"). It ends on its own when either side closes.
 */
const RELAY = ['nc', '127.0.0.1', '5432']

/** Bytes from Postgres beyond this end the connection: one huge value must not be buffered before it is cut off. */
const wireMax = (maxBytes: number) => maxBytes * 4 + 64 * 1024

interface Message { name: string }

/**
 * Runs one statement as `q.role` (its own login, never SET ROLE from a superuser) in a READ ONLY transaction that is
 * always rolled back. Speaks the wire protocol, so psql's backslash commands don't exist here, and the extended
 * protocol's Parse refuses a second statement. Without `q.sql` only the connection and the role are checked.
 */
export async function pgQuery(docker: Docker, slug: string, service: string, q: PgQuery): Promise<PgQueryResult> {
  const info = await findContainer(docker, slug, service)
  if (!info || info.State !== 'running') throw new Error(`Service ${service} is not running`)
  const wallMs = q.timeoutMs + 5000
  const exec = await docker.getContainer(info.Id).exec({
    Cmd: RELAY, AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false
  })
  const stream = await exec.start({ hijack: true, stdin: true }) as Duplex
  const out = new PassThrough()
  docker.modem.demuxStream(stream, out, new PassThrough().resume())

  const result: PgQueryResult = { columns: [], rows: [], truncated: null }
  let failure: Error | null = null
  let turn: { onMessage: (m: Message) => void, resolve: () => void, reject: (e: Error) => void } | null = null
  /** Ends the current step now, without waiting for ReadyForQuery. */
  const fail = (e: Error) => {
    failure ??= e
    turn?.reject(failure)
  }
  const cut = (why: 'rows' | 'size') => {
    result.truncated = why
    turn?.resolve()
  }
  /** Sends messages and waits until Postgres is ready again; the first error of the step rejects. */
  const step = (data: Buffer, onMessage: (m: Message) => void = () => {}) => new Promise<void>((resolve, reject) => {
    if (failure) return reject(failure)
    turn = { onMessage, resolve, reject }
    stream.write(data)
  }).finally(() => (turn = null))

  let wire = 0
  let sizeLimited = false
  out.on('data', (b: Buffer) => {
    wire += b.length
    if (wire <= wireMax(q.maxBytes) || !turn) return
    if (sizeLimited) cut('size')
    else fail(new PgQueryError('postgres', 'Postgres sent too much data'))
  })
  let error: DatabaseError | null = null
  parse(out, (msg) => {
    const m = msg as Message
    if (!turn) return
    if (m.name === 'error') {
      error ??= msg as unknown as DatabaseError
      // After FATAL (no such role, database or connection slot) no ReadyForQuery follows.
      if (error.severity === 'FATAL' || error.severity === 'PANIC') fail(toQueryError(error))
    } else if (m.name.startsWith('authentication') && m.name !== 'authenticationOk') {
      fail(new PgQueryError('auth', 'Postgres asks for a password on its own loopback address: pg_hba.conf has no trust rule for 127.0.0.1'))
    } else if (m.name === 'copyInResponse' || m.name === 'copyOutResponse') {
      fail(new PgQueryError('postgres', 'COPY is not supported; use SELECT'))
    } else if (m.name === 'readyForQuery') {
      if (error) turn.reject(toQueryError(error))
      else turn.resolve()
      error = null
    } else {
      turn.onMessage(m)
    }
  }).catch(() => {})
  const closed = new Promise<void>((resolve) => {
    stream.on('close', resolve)
    stream.on('end', resolve)
    stream.on('error', () => resolve())
  })
  void closed.then(() => fail(new PgQueryError('connect', 'Could not connect to Postgres in the container (it may be starting, or the image has no nc), or it closed the connection')))
  const wall = setTimeout(() => fail(new PgQueryError('timeout', `No answer within ${wallMs / 1000} s`)), wallMs)

  try {
    await step(serialize.startup({ user: q.role, database: q.database, application_name: 'chronos-query' }))
    let role = ''
    // The role check is part of the transaction on purpose: it takes the first snapshot, and after that Postgres
    // refuses SET TRANSACTION READ WRITE. It runs on every query, so a role that gained rights later is refused too.
    await step(serialize.query([
      'BEGIN TRANSACTION READ ONLY',
      `SET LOCAL statement_timeout = ${Math.ceil(q.timeoutMs)}`,
      `SET LOCAL lock_timeout = ${Math.ceil(Math.min(q.timeoutMs, 2000))}`,
      `SET LOCAL idle_in_transaction_session_timeout = ${Math.ceil(wallMs)}`,
      queryRoleSql
    ].join(';\n')), (m) => {
      if (m.name === 'dataRow') role = (m as Message & { fields: string[] }).fields[0]!
    })
    const issue = queryRoleIssue(queryRoleSchema.parse(JSON.parse(role)))
    if (issue) throw new PgQueryError('role', `Role ${q.role} ${issue}`)
    if (q.sql === undefined) return result

    let bytes = 0
    sizeLimited = true
    wire = 0
    await step(Buffer.concat([
      serialize.parse({ text: q.sql }),
      serialize.bind(),
      serialize.describe({ type: 'P' }),
      // One row more than asked for, to know whether there is more; Postgres stops producing rows after it. A single
      // Execute also means statement_timeout can't be switched off by the statement itself.
      serialize.execute({ rows: q.maxRows + 1 }),
      serialize.sync()
    ]), (m) => {
      if (m.name === 'rowDescription') result.columns = (m as Message & { fields: { name: string }[] }).fields.map(f => f.name)
      if (m.name !== 'dataRow' || result.truncated) return
      if (result.rows.length === q.maxRows) return void (result.truncated = 'rows')
      const row = (m as Message & { fields: (string | null)[] }).fields
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1
      if (bytes > q.maxBytes) cut('size')
      else result.rows.push(row)
    })
    return result
  } finally {
    clearTimeout(wall)
    // Closing the connection rolls back as well; this is the orderly way when Postgres is listening.
    if (!failure && result.truncated !== 'size') {
      stream.write(Buffer.concat([serialize.query('ROLLBACK'), serialize.end()]))
      stream.end()
      // The role's connection slot is free again before the next query starts.
      await Promise.race([closed, new Promise(r => setTimeout(r, 1000))])
    }
    stream.destroy()
  }
}

function toQueryError(e: DatabaseError) {
  const at = e.position ? ` at character ${e.position}` : ''
  return new PgQueryError('postgres', `${e.message}${at} (SQLSTATE ${e.code})${e.hint ? `. Hint: ${e.hint}` : ''}`, e.code)
}
