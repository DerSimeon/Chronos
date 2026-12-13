import type { NodeDriver } from '../node/driver'
import { createLocalDriver } from '../node/local'

let local: NodeDriver | undefined

export function useNode(nodeId = 'local'): NodeDriver {
  if (nodeId !== 'local') throw createError({ statusCode: 404, statusMessage: `Unknown node ${nodeId}`, data: { code: 'not_found' } })
  local ??= createLocalDriver()
  return local
}

/**
 * Creates the local Node row unless it exists. INSERT ... ON CONFLICT DO NOTHING: startup plugins call this
 * concurrently, and an upsert (read, then insert) lets both insert and one fail on Node_pkey.
 */
export async function ensureLocalNode() {
  await usePrisma().node.createMany({ data: [{ id: 'local', name: 'local' }], skipDuplicates: true })
}
