import { describe, expect, it } from 'vitest'
import { queryAccessOf, queryRoleIssue, readableTables } from '../../server/utils/pg-sql'

describe('query role rules', () => {
  const plain = { superuser: false, createrole: false, createdb: false, replication: false, bypassrls: false, member: false }
  it('a plain role passes', () => expect(queryRoleIssue(plain)).toBeNull())
  it.each([
    ['superuser', /superuser/], ['createrole', /CREATEROLE/], ['createdb', /CREATEDB/], ['replication', /REPLICATION/], ['bypassrls', /BYPASSRLS/], ['member', /member/]
  ] as const)('%s is refused', (k, why) => expect(queryRoleIssue({ ...plain, [k]: true })).toMatch(why))
})

describe('query setting', () => {
  it.each([
    ['nothing set', {}, null],
    ['null', null, null],
    ['role only', { role: 'r' }, null],
    ['empty role', { role: '', database: 'd' }, null],
    ['NUL would add startup parameters', { role: 'r\0options', database: 'd' }, null],
    ['too long', { role: 'r'.repeat(64), database: 'd' }, null],
    ['valid', { role: 'balancing_read', database: 'haven_prod' }, { role: 'balancing_read', database: 'haven_prod' }]
  ])('%s', (_, queryAccess, want) => expect(queryAccessOf({ queryAccess })).toEqual(want))
})

it('readableTables groups columns by table', () => {
  expect(readableTables([['a', 't', 'table', 'x', 'integer'], ['a', 't', 'table', 'y', 'text'], ['b', 't', 'view', 'x', 'integer']])).toEqual([
    { schema: 'a', name: 't', kind: 'table', columns: [{ name: 'x', type: 'integer' }, { name: 'y', type: 'text' }] },
    { schema: 'b', name: 't', kind: 'view', columns: [{ name: 'x', type: 'integer' }] }
  ])
})
