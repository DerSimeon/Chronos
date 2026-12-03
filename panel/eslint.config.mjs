// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'

// Only server/node/ may touch Docker, processes or the filesystem (see docs/PLAN.md §2).
const hostAccess = ['dockerode', 'child_process', 'node:child_process', 'fs', 'node:fs', 'fs/promises', 'node:fs/promises']

export default withNuxt(
  { ignores: ['server/generated/**'] },
  {
    files: ['server/**/*.ts'],
    ignores: ['server/node/**'],
    rules: { 'no-restricted-imports': ['error', { paths: hostAccess }] }
  }
)
