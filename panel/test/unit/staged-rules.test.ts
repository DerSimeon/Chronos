import { describe, expect, it } from 'vitest'
import { isUploadTemp, planStaged, type StagedEntry } from '../../server/utils/staged-rules'

const f = (path: string, size = 1): StagedEntry => ({ path, type: 'file', size })

describe('isUploadTemp', () => {
  it.each([
    ['.a.jar.chronos-12-34', true],
    ['.b.jar.chronos-1-2', true],
    ['.x.chronos-999-1733580000000', true],
    ['a.chronos.jar', false],
    ['a.jar', false],
    ['.a.jar', false],
    ['.a.jar.chronos-12', false],
    ['a.jar.chronos-12-34', false],
    ['.world.zip.chronos-upload-0f9c2a7e-1b2c', true],
    ['.world.zip.chronos-upload-', false],
    ['world.zip.chronos-upload-0f9c2a7e', false]
  ])('%j → %s', (name, temp) => {
    expect(isUploadTemp(name)).toBe(temp)
  })
})

describe('planStaged', () => {
  it.each<[string, StagedEntry[], { replace?: { path: string, size: number }[], remove?: string[], conflicts?: string[] }]>([
    ['empty', [], {}],
    ['replace', [f('a.jar', 5)], { replace: [{ path: 'a.jar', size: 5 }] }],
    ['nested replace', [f('data/plugins/a.jar', 7)], { replace: [{ path: 'data/plugins/a.jar', size: 7 }] }],
    ['delete marker', [f('old.jar.del', 0)], { remove: ['old.jar'] }],
    ['nested delete marker', [f('data/plugins/a-0.jar.del', 0)], { remove: ['data/plugins/a-0.jar'] }],
    ['non-empty marker', [f('a.jar.del', 3)], { conflicts: ['a.jar.del: deletion marker is not empty'] }],
    ['X and X.del both staged', [f('a.jar'), f('a.jar.del', 0)], { conflicts: ['a.jar: staged and marked for deletion'] }],
    ['X.del before X', [f('a.jar.del', 0), f('a.jar')], { conflicts: ['a.jar: staged and marked for deletion'] }],
    ['symlink', [{ path: 'data/link', type: 'symlink', size: 0 }], { conflicts: ['data/link: is not a regular file in staged'] }],
    ['dirs ignored', [{ path: 'data', type: 'dir', size: 0 }, { path: 'data.del', type: 'dir', size: 0 }], {}],
    ['upload temp skipped', [f('data/.a.jar.chronos-12-34')], {}],
    ['not a temp', [f('a.chronos.jar', 3)], { replace: [{ path: 'a.chronos.jar', size: 3 }] }],
    ['bare .del names no file', [f('data/.del', 0)], { conflicts: ['data/.del: deletion marker names no file'] }],
    ['marker of a marker', [f('a.del.del', 0)], { remove: ['a.del'] }],
    ['mixed', [f('a.jar', 2), f('b.jar.del', 0), f('c/d.yml', 4)], { replace: [{ path: 'a.jar', size: 2 }, { path: 'c/d.yml', size: 4 }], remove: ['b.jar'] }]
  ])('%s', (_, entries, want) => {
    expect(planStaged(entries)).toEqual({ replace: [], remove: [], conflicts: [], ...want })
  })
})
