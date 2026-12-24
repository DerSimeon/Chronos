import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSecretFiles, writeSecretFiles } from '../../server/node/local/secrets'

let base: string
let secrets: string
let override: string
const file = (name: string, content = 'SECRET=1') => ({ name, content, writable: false })
const read = (...p: string[]) => readFileSync(path.join(secrets, ...p), 'utf8')

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'chronos-secrets-'))
  secrets = path.join(base, 'secrets')
  mkdirSync(secrets, { mode: 0o700 })
  mkdirSync(path.join(base, 'stacks', 's'), { recursive: true })
  override = path.join(base, 'stacks', 's', 'chronos.secrets.yml')
  vi.stubEnv('CHRONOS_DATA_ROOT', base)
  vi.stubEnv('CHRONOS_SECRETS_DIR', secrets)
  vi.stubEnv('CHRONOS_SECRETS_HOST_DIR', '/host/secrets')
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const d of readdirSync(secrets)) chmodSync(path.join(secrets, d), 0o700)
  rmSync(base, { recursive: true, force: true })
})

describe('writeSecretFiles', () => {
  it('writes files, folder copies and the override, and drops files no longer listed', async () => {
    await writeSecretFiles('s', [file('old')], 'v1')
    await writeSecretFiles('s', [file('a'), { name: 'dir', files: [{ name: 'b.yml', content: 'B' }], writable: true }], 'v2')
    expect(read('s', 'a')).toBe('SECRET=1')
    expect(read('s', 'dir', 'b.yml')).toBe('B')
    expect(readdirSync(path.join(secrets, 's')).sort()).toEqual(['a', 'dir'])
    expect(readFileSync(override, 'utf8')).toBe('v2')
  })

  it('keeps the directory it owns (running containers keep their mount)', async () => {
    await writeSecretFiles('s', [file('a')], '')
    const { ino } = statSync(path.join(secrets, 's', 'a'))
    await writeSecretFiles('s', [file('a', 'new')], '')
    expect(statSync(path.join(secrets, 's', 'a')).ino).toBe(ino)
    expect(read('s', 'a')).toBe('new')
  })

  it('replaces a directory Docker left in place of the file', async () => {
    mkdirSync(path.join(secrets, 's', 'a'), { recursive: true })
    await writeSecretFiles('s', [file('a')], '')
    expect(read('s', 'a')).toBe('SECRET=1')
  })
})

// Stands in for a directory Docker created as root: the panel can't change anything in it. Root and Windows ignore modes.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a stack directory the panel cannot write to', () => {
  beforeEach(() => {
    mkdirSync(path.join(secrets, 's', 'a'), { recursive: true })
    chmodSync(path.join(secrets, 's'), 0o555)
  })

  it('is replaced on write', async () => {
    await writeSecretFiles('s', [file('a')], 'v')
    expect(read('s', 'a')).toBe('SECRET=1')
    expect(statSync(path.join(secrets, 's')).mode & 0o777).toBe(0o700)
    expect(readFileSync(override, 'utf8')).toBe('v')
  })

  it('is out of the way after clear, and the next write works', async () => {
    writeFileSync(override, 'v')
    await clearSecretFiles('s')
    expect(existsSync(path.join(secrets, 's'))).toBe(false)
    expect(existsSync(override)).toBe(false)
    await writeSecretFiles('s', [file('a')], 'v')
    expect(read('s', 'a')).toBe('SECRET=1')
  })
})
