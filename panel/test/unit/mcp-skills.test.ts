import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'
import { describe, expect, it } from 'vitest'

/** The skills shipped in server/assets/skills must be valid Agent Skills (strict: any problem throws). */
const dir = path.join(__dirname, '../../server/assets/skills')

describe('mcp skills', () => {
  it('every skill loads under strict rules and names only tools that exist', async () => {
    const files: Record<string, string> = {}
    for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (name.endsWith('.md')) files[name.split(path.sep).join('/')] = readFileSync(path.join(dir, name), 'utf8')
    }
    const catalog = await SkillsExtension.load(memorySkillFiles(files), { strict: true })
    expect(catalog.entries.map(s => s.frontmatter.name)).toEqual(['chronos-files', 'chronos-stacks'])
    const tools = new Set([...readFileSync(path.join(__dirname, '../../server/routes/mcp.ts'), 'utf8').matchAll(/registerTool\('(\w+)'/g)].map(m => m[1]))
    for (const [file, text] of Object.entries(files)) {
      for (const [, used] of text.matchAll(/`([a-z]+_[a-z_]+)`/g)) expect(tools.has(used!) || !/^[a-z]+_[a-z]+$/.test(used!), `${file}: ${used}`).toBe(true)
    }
  })
})
