import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'

let skills: Promise<SkillsExtension> | undefined

/**
 * Agent Skills served over MCP (SEP-2640, `skill://<name>/SKILL.md`): how Chronos works, for agents. Files live in
 * `server/assets/skills/<name>/`, bundled with the server; built once, they never change at runtime.
 */
export function mcpSkills() {
  skills ??= (async () => {
    const storage = useStorage('assets:server')
    const files: Record<string, string> = {}
    for (const key of await storage.getKeys('skills')) {
      files[key.split(':').slice(1).join('/')] = String(await storage.getItem(key))
    }
    return SkillsExtension.load(memorySkillFiles(files), { strict: true })
  })()
  return skills
}
