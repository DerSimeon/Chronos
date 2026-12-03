import type { NodeDriver } from '../node/driver'
import { createLocalDriver } from '../node/local'

let local: NodeDriver | undefined

export function useNode(nodeId = 'local'): NodeDriver {
  if (nodeId !== 'local') throw createError({ statusCode: 404, statusMessage: `Unknown node ${nodeId}`, data: { code: 'not_found' } })
  local ??= createLocalDriver()
  return local
}
