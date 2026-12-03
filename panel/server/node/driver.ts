/**
 * Panel-to-node boundary. Everything that touches Docker or the host filesystem goes through this.
 * v1 has only LocalDriver; a remote agent later implements the same interface over HTTP/WS.
 */
export interface NodeDriver {
  ping(): Promise<NodePing>
}

export interface NodePing {
  ok: boolean
  version?: string
  apiVersion?: string
  error?: string
}
