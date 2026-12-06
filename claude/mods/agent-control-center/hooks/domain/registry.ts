// Vista unificada de agentes: concilia lo que Herdr detecta con lo registrado (mod o skill) y lo inferido.
// Cada dato lleva su procedencia; lo desconocido se muestra como tal. Puro (sin $).
import type { AgentView, Counters, Field, LiveAgent, OrchestratorChoice, Provenance } from '../../types'
import type { AgentRecord, AgentSpec, LoadedRun } from '../orchestration/model'
import { agentLabel } from '../herdr/parse'
import type { Inferred } from './transcript'

export const UNKNOWN: Field = { value: null, provenance: '?' }

export function field(value: string | null | undefined, provenance: Provenance): Field {
  return value ? { value, provenance } : UNKNOWN
}

export function fieldText(item: Field): string {
  return item.value ?? '?'
}

/** Miembro registrado de una ejecución. */
export type Membership = { run: string; spec: AgentSpec; record: AgentRecord; isOperable: boolean }

/**
 * Índice por `terminal_id` (o por `pane_id` + arnés mientras aún no hay identidad).
 * Con identidad, el panel no basta: Herdr reutiliza identificadores de panel.
 */
export function memberships(runs: readonly LoadedRun[]): { byTerminal: Map<string, Membership>; byPane: Map<string, Membership> } {
  const byTerminal = new Map<string, Membership>()
  const byPane = new Map<string, Membership>()
  for (const { state, isLegacy } of runs) {
    for (const spec of state.plan.agents) {
      const record = state.agents[spec.name]
      if (!record) continue
      const member: Membership = { run: state.run, spec, record, isOperable: !isLegacy && state.owner === 'plugin' }
      const terminal = record.identity?.terminal_id
      if (terminal) {
        if (!byTerminal.has(terminal)) byTerminal.set(terminal, member)
      } else if (record.pane_id) {
        const key = `${record.pane_id}|${spec.harness}`
        if (!byPane.has(key)) byPane.set(key, member)
      }
    }
  }
  return { byTerminal, byPane }
}

export function sandboxFor(spec: AgentSpec): string | null {
  if (spec.permission === 'Bypass') return 'none (bypass)'
  if (spec.harness === 'codex') {
    if (spec.mode === 'Plan') return 'read-only'
    return spec.permission === 'Default' ? null : 'workspace-write'
  }
  if (spec.harness === 'opencode' && spec.mode === 'Plan' && spec.strict_read_only) return 'strict read-only rules'
  return spec.mode === 'Plan' ? 'plan mode' : null
}

/** Estado presentado: funcional si existe (salvo bloqueo nativo, que siempre manda); si no, el nativo. */
export function displayState(view: Pick<AgentView, 'functional' | 'live'>): string {
  if (view.live.status === 'blocked') return 'Approval required'
  if (view.functional) return view.functional
  switch (view.live.status) {
    case 'working': return 'Working'
    case 'done': return 'Done (unseen)'
    case 'idle': return 'Ready'
    default: return 'Unknown'
  }
}

/**
 * Construye la vista. `runs` deben venir ordenadas de más reciente a más antigua.
 * `hostPane` marca (no excluye) el panel de la sesión anfitriona.
 */
export function buildViews(
  live: readonly LiveAgent[],
  runs: readonly LoadedRun[],
  orchestrator: OrchestratorChoice | null,
  infer: (agent: LiveAgent) => Inferred | null,
  hostPane: string | null,
): AgentView[] {
  const { byTerminal, byPane } = memberships(runs)
  return live.map(agent => {
    const membership = byTerminal.get(agent.terminalId) ?? byPane.get(`${agent.paneId}|${agent.harness ?? '?'}`) ?? null
    const isOrchestrator = Boolean(orchestrator && orchestrator.terminalId === agent.terminalId)
    const isHost = hostPane !== null && agent.paneId === hostPane
    if (membership) {
      const { spec, record } = membership
      return {
        live: agent,
        name: spec.name,
        harness: spec.harness,
        origin: 'reg' as const,
        model: field(spec.model || 'harness default', 'reg'),
        reasoning: field(spec.effort, 'reg'),
        mode: field(spec.mode, 'reg'),
        sandbox: field(sandboxFor(spec), 'reg'),
        approval: field(spec.permission, 'reg'),
        task: spec.task || null,
        functional: record.status,
        note: record.note ?? null,
        run: membership.run,
        runOwner: membership.isOperable ? 'plugin' as const : 'skill' as const,
        isOrchestrator,
        isHost,
        transcript: null,
      }
    }
    const inferred = infer(agent)
    const mode = inferred?.permissionMode
      ? inferred.permissionMode === 'plan' ? 'Plan' : `Build (${inferred.permissionMode})`
      : null
    return {
      live: agent,
      name: agentLabel(agent),
      harness: agent.harness ?? '?',
      origin: 'det' as const,
      model: field(inferred?.model, 'inf'),
      reasoning: field(inferred?.effort, 'inf'),
      mode: field(mode, 'inf'),
      sandbox: field(inferred?.sandbox, 'inf'),
      approval: field(inferred?.approval ?? inferred?.permissionMode, 'inf'),
      task: null,
      functional: null,
      note: null,
      run: null,
      runOwner: null,
      isOrchestrator,
      isHost,
      transcript: inferred?.transcript ?? null,
    }
  })
}

/** Contadores: total, activos, pendientes (bloqueados) y finalizados (registrados y aceptados). */
export function countAgents(views: readonly AgentView[]): Pick<Counters, 'total' | 'active' | 'pending' | 'done'> {
  return {
    total: views.length,
    active: views.filter(view => view.live.status === 'working').length,
    pending: views.filter(view => view.live.status === 'blocked').length,
    done: views.filter(view => view.functional === 'Completed').length,
  }
}
