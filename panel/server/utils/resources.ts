import { stackLayout } from './network-rules'
import { composeServices, envOf, escapeEnv } from './env-rules'

interface ResourceStack { compose: string, primaryService: string | null, cpuLimit: number | null, memoryLimitMb: number | null, resourceOptions: unknown }
/** `ports` is required: an override written without them would drop the stack's extra ports. */
type OverrideStack = ResourceStack & { slug: string, internalPorts: string[], networks: string[], ports: { port: number, protocol: string, kind: string }[], env: unknown }

/** Stored options; a row that no longer parses (schema changed) counts as no options. */
export const optionsOf = (s: ResourceStack): ResourceOptions => resourceOptionsSchema.catch({}).parse(s.resourceOptions ?? {})
const limitsOf = (s: ResourceStack): Limits => ({ cpus: s.cpuLimit, memoryMb: s.memoryLimitMb })
function targets(s: ResourceStack) {
  try {
    return limitTargets(s.compose, s.primaryService)
  } catch {
    return [] // unparseable compose never reaches deploy (validateCompose); nothing to limit
  }
}

/** chronos.override.yml content for a stack. */
export const stackOverride = (s: OverrideStack) => resourceOverride(targets(s), limitsOf(s), optionsOf(s), s.primaryService, s.ports.filter(p => p.kind === 'extra'), stackLayout(s), escapeEnv(envOf(s), composeServices(s.compose)))

/** What the stack reserves (limits x the services they apply to). */
export const stackAllocation = (s: ResourceStack) => allocation(limitsOf(s), targets(s).length)

/** CHRONOS_BUDGET_CPUS / CHRONOS_BUDGET_MEMORY (e.g. 8 and 32G); unset = no budget. */
export function nodeBudget(): Budget {
  const cpus = Number(process.env.CHRONOS_BUDGET_CPUS)
  return { cpus: cpus > 0 ? cpus : null, memoryMb: parseMemoryMb(process.env.CHRONOS_BUDGET_MEMORY) }
}

/** Allocations of the stacks with a running container, keyed by stack id. */
export async function runningAllocations(nodeId: string) {
  const running = new Set((await useNode(nodeId).projectContainers()).filter(c => c.state === 'running').map(c => c.project))
  const stacks = await usePrisma().stack.findMany({ where: { nodeId } })
  return new Map(stacks.filter(s => running.has(`chr-${s.slug}`)).map(s => [s.id, stackAllocation(s)]))
}

/** Throws 409 if starting this stack would break the node budget. Call before up/redeploy. */
export async function assertBudget(stack: ResourceStack & { id: string, nodeId: string }) {
  const budget = nodeBudget()
  if (budget.cpus === null && budget.memoryMb === null) return
  const others = [...(await runningAllocations(stack.nodeId)).entries()].filter(([id]) => id !== stack.id).map(([, a]) => a)
  const problem = budgetProblem(budget, stackAllocation(stack), others)
  if (problem) throw createError({ statusCode: 409, statusMessage: problem, data: { code: 'over_budget' } })
}
