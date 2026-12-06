// Planificación de Delegate: valida la configuración, resuelve estrategia y lanzamientos y produce
// un plan confirmable cuyo token es el sha256 de su forma canónica. Port de plan.rs.
// La E/S (directorios, Git, descubrimiento) llega inyectada: la función es determinista en pruebas.
import { resolveLaunch } from '../adapters/rules'
import type { Report } from '../adapters/types'
import { exceedsCommandLength } from '../herdr/parse'
import { canonicalJson, sha256 } from '../util'
import { capacity, ownedRects } from './layout'
import { type AgentSpec, type Context, type GitInfo, type Launch, MAX_AGENTS, type Plan, STRATEGIES } from './model'
import { relativeTo } from './paths'
import { addSequence, boolean, canShareInParallel, choice, graph, normalizeAgent, PLAN_FIELDS, type Raw, SpecError, textField } from './spec'

export type PlanIo = {
  /** Ruta real de un directorio existente, o null. */
  resolveDir: (path: string) => Promise<string | null>
  gitProbe: (cwd: string) => Promise<GitInfo | null>
  /** Tipo del objeto `<head>:<subruta>` en Git (`tree` si el directorio existe en HEAD). */
  gitObjectType: (root: string, object: string) => Promise<string | null>
  discover: (harness: string, cwd: string) => Promise<Report>
  isWindows: boolean
}

const fail = (message: string): never => {
  throw new SpecError(message)
}

async function verifyWorktree(agent: AgentSpec, isDirtyAcknowledged: boolean, io: PlanIo): Promise<void> {
  const info = agent.git?.head ? agent.git : null
  if (!info) return fail(`${agent.name}: el worktree requiere un repositorio Git con HEAD.`)
  if (info.dirty && !isDirtyAcknowledged) {
    fail(`${agent.name}: el worktree parte de HEAD y excluye cambios locales. Confirma esa base o usa ejecución compartida.`)
  }
  const sub = relativeTo(agent.cwd, info.root) ?? ''
  if (sub && (await io.gitObjectType(info.root, `${info.head}:${sub}`)) !== 'tree') {
    fail(`${agent.name}: el directorio no existe en el HEAD del worktree.`)
  }
}

/** Huella del plan: cualquier edición produce un token distinto. */
export async function confirmation(plan: Plan): Promise<string> {
  const { confirmation: _ignored, ...rest } = plan
  return sha256(canonicalJson(rest))
}

/** Valida y resuelve una configuración en un plan confirmable. Lanza SpecError con el motivo. */
export async function planRun(raw: unknown, context: Context, io: PlanIo): Promise<Plan> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('La configuración contiene campos desconocidos.')
  const data = raw as Raw
  if (Object.keys(data).some(key => !(PLAN_FIELDS as readonly string[]).includes(key))) fail('La configuración contiene campos desconocidos.')
  const items = data['agents']
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_AGENTS) fail(`Configura entre 1 y ${MAX_AGENTS} agentes.`)
  const list = items as unknown[]
  const caller = context.caller
  const isCompact = boolean(data, 'allow_compact', false)
  if (list.length > capacity(context.layout, caller.pane_id, isCompact)) {
    fail('No hay espacio suficiente en el panel de origen; reduce la cantidad o amplía la terminal.')
  }
  const objective = textField(data, 'objective', '')
  // Directorios resueltos antes de normalizar (la normalización es pura).
  const resolved = new Map<string, string | null>()
  for (const item of list) {
    const cwd = item && typeof item === 'object' ? (item as Raw)['cwd'] : undefined
    const text = typeof cwd === 'string' ? cwd : caller.cwd
    if (!resolved.has(text)) resolved.set(text, await io.resolveDir(text))
  }
  const known = ['claude', 'codex', 'opencode', 'kimi']
  const agents = list.map((item, i) => normalizeAgent(item, i + 1, caller.cwd, objective, known, path => resolved.get(path) ?? null))
  const unsupported = [...new Set(agents.map(a => a.harness).filter(h => !context.herdrKinds.includes(h)))]
  if (unsupported.length > 0) fail(`La versión de Herdr no anuncia estos arneses: ${unsupported.sort().join(', ')}.`)
  if (agents.some(a => context.liveNames.includes(a.name))) fail('Un nombre solicitado ya pertenece a un agente activo en Herdr.')
  const ancestry = graph(agents)
  if (agents.length > 1 && !agents.every(a => a.task.trim())) fail('Para varios agentes, describe el encargo o rol específico de cada uno.')
  if (agents.length > 1 && new Set(agents.map(a => a.task.trim())).size !== agents.length) {
    fail('Dos agentes tienen el mismo encargo. Separa responsabilidades o delimita la revisión.')
  }
  const isDirtyAcknowledged = boolean(data, 'ack_dirty_baseline', false)
  for (const agent of agents) {
    agent.git = await io.gitProbe(agent.cwd)
    if (agent.isolation === 'worktree') await verifyWorktree(agent, isDirtyAcknowledged, io)
  }
  const requested = choice(data, 'strategy', 'Auto', STRATEGIES)
  let strategy = requested
  const isIndependent = [...ancestry.values()].every(set => set.size === 0)
  const conflicts: [string, string][] = []
  agents.forEach((left, i) => {
    for (const right of agents.slice(i + 1)) {
      const isRelated = ancestry.get(left.name)?.has(right.name) || ancestry.get(right.name)?.has(left.name)
      if (!isRelated && !canShareInParallel(left, right)) conflicts.push([left.name, right.name])
    }
  })
  if (strategy === 'Auto') strategy = isIndependent && conflicts.length === 0 ? 'Parallel' : 'Sequential'
  if (strategy === 'Sequential' || strategy === 'Pipeline') {
    // Conserva el orden elegido por el usuario; en Auto ordena por número de ancestros (estable).
    if (requested === 'Auto') agents.sort((a, b) => (ancestry.get(a.name)?.size ?? 0) - (ancestry.get(b.name)?.size ?? 0))
    if (strategy === 'Pipeline' && !agents.every(a => a.deliverable.trim())) fail('Pipeline requiere un entregable por fase.')
    addSequence(agents)
    graph(agents)
  }
  if (strategy === 'Parallel' && !isIndependent) fail('Parallel requiere agentes sin dependencias. Usa Collaborative, Pipeline o Sequential.')
  if ((strategy === 'Parallel' || strategy === 'Collaborative') && conflicts.length > 0) {
    const [l, r] = conflicts[0] ?? ['', '']
    fail(`${l} y ${r} comparten un ámbito con escrituras. Separa rutas, usa worktrees o agrega una dependencia.`)
  }
  const launch: Record<string, Launch> = {}
  const verification: Record<string, unknown> = {}
  const reports = await Promise.all(agents.map(agent => io.discover(agent.harness, agent.cwd)))
  agents.forEach((agent, i) => {
    const report = reports[i]!
    if (agent.native_agent && !report.agents.some(a => a.id === agent.native_agent)) fail(`${agent.name}: agente nativo no descubierto.`)
    launch[agent.name] = resolveLaunch(agent, report)
    const probe = ['herdr', 'agent', 'prompt', agent.name, `${objective}${agent.task}`, '--wait', 'x'.repeat(1024)]
    if (exceedsCommandLength(probe, io.isWindows)) fail('El mensaje supera el límite de transporte; reduce el encargo o el contexto.')
    verification[agent.name] = { version: report.version, auth: report.auth }
  })
  const geometry: Record<string, [number, number]> = {}
  for (const [pane, cell] of ownedRects(context.layout, new Set([caller.pane_id]))) geometry[pane] = cell
  const plan: Plan = {
    agents, objective, strategy, allow_compact: isCompact, ack_dirty_baseline: isDirtyAcknowledged, caller,
    herdr: context.herdr, geometry, verification, launch, confirmation: '',
  }
  plan.confirmation = await confirmation(plan)
  return plan
}
