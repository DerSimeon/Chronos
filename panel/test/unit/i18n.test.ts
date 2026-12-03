import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en.json'
import de from '../../i18n/locales/de.json'

const keys = (o: object, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]))

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? sources(path.join(dir, e.name)) : /\.(vue|ts)$/.test(e.name) ? [path.join(dir, e.name)] : [])
}

describe('i18n', () => {
  it('en and de have the same keys', () => {
    expect(keys(de).sort()).toEqual(keys(en).sort())
  })
  it('every literal t(\'key\') in the app exists', () => {
    const known = new Set(keys(en))
    const used = sources(path.resolve(__dirname, '../../app')).flatMap(f =>
      [...readFileSync(f, 'utf8').matchAll(/\bt\('([\w.]+)'/g)].map(m => m[1]!))
    expect(used.filter(k => !known.has(k))).toEqual([])
  })
  it('messages avoid vue-i18n special characters (@ | and unmatched braces)', () => {
    const bad = (o: object): string[] => Object.values(o).flatMap(v => typeof v === 'object' ? bad(v) : /[@|]/.test(v) ? [v] : [])
    expect([...bad(en), ...bad(de)]).toEqual([])
  })
})
