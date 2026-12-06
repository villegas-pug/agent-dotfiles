// Lista de agentes: clasificación de estado, filtros, búsqueda, orden, acción primaria y campos agrupados.
// Puro (sin $): solo consume la fotografía del monitor. Identidad siempre por terminal (R3), nunca por nombre.
import type { AgentView, Envelope, InboxRequest, PaneUi, PlanDoc, Provenance, ResultItem, SortKey, StateFilter, Tab } from '../../types'
import { resultKey } from './results'

/** Estado clasificado de un agente (decide color, filtro y acción primaria). */
export type AgentState = 'approval' | 'blocked' | 'failed' | 'planReady' | 'working' | 'planning' | 'reviewing' | 'done' | 'ready' | 'unknown'

/** Lo que se cruza con cada agente (siempre por `terminalId`, salvo Results que pasa por la ejecución registrada). */
export type Links = {
  requests: readonly InboxRequest[]
  plans: readonly PlanDoc[]
  results: readonly ResultItem[]
}

/** Clave estable de un agente: terminal, o panel mientras Herdr no informe identidad. */
export const agentKey = (view: AgentView): string => view.live.terminalId || view.live.paneId

export function requestOf(view: AgentView, links: Links): InboxRequest | null {
  const terminal = view.live.terminalId
  return terminal ? links.requests.find(request => request.terminalId === terminal) ?? null : null
}

/** Un plan pendiente de revisión: su clave es el `terminalId` (sources/plans.ts). */
export function pendingPlanOf(view: AgentView, links: Links): PlanDoc | null {
  const terminal = view.live.terminalId
  return terminal ? links.plans.find(doc => doc.key === terminal && doc.status === 'pending') ?? null : null
}

/** Resultado de la ejecución registrada del agente (la identidad ya la resolvió el registro, terminal primero). */
export function resultOf(view: AgentView, links: Links): ResultItem | null {
  if (!view.run) return null
  return links.results.find(item => item.run === view.run && item.agent === view.name) ?? null
}

/** Total: todo estado que produce el dominio cae en una clase. */
export function classify(view: AgentView, links: Links): AgentState {
  if (view.live.status === 'blocked') return 'approval'
  switch (view.functional) {
    case 'Blocked': return 'blocked'
    case 'Failed': return 'failed'
    case 'Reviewing': return 'reviewing'
    default: break
  }
  if (pendingPlanOf(view, links)) return 'planReady'
  switch (view.functional) {
    case 'Planning': return 'planning'
    case 'Working': return 'working'
    case 'Completed': return 'done'
    case 'Ready': return 'ready'
    case 'Unknown': return 'unknown'
    default: break
  }
  switch (view.live.status) {
    case 'working': return 'working'
    case 'done': return 'done'
    case 'idle': return 'ready'
    default: return 'unknown'
  }
}

/** Etiqueta corta del estado clasificado. */
export const STATE_LABEL: Record<AgentState, string> = {
  approval: 'Approval required',
  blocked: 'Blocked',
  failed: 'Failed',
  planReady: 'Plan ready',
  working: 'Working',
  planning: 'Planning',
  reviewing: 'Reviewing',
  done: 'Completed',
  ready: 'Ready',
  unknown: 'Unknown',
}

/** Prioridad de atención: menor = antes. */
const RANK: Record<AgentState, number> = { approval: 0, blocked: 1, failed: 2, planReady: 3, reviewing: 4, working: 5, planning: 6, unknown: 7, done: 8, ready: 9 }
export const rankOf = (state: AgentState): number => RANK[state]

/** Estados que piden una decisión del usuario / un desbloqueo. */
export const isPending = (state: AgentState): boolean => state === 'approval' || state === 'planReady'
export const isAttention = (state: AgentState): boolean => state === 'approval' || state === 'blocked' || state === 'failed' || state === 'planReady'

export function matchesFilter(state: AgentState, filter: StateFilter): boolean {
  switch (filter) {
    case 'all': return true
    case 'active': return state === 'working' || state === 'planning' || state === 'reviewing'
    case 'pending': return isPending(state)
    case 'blocked': return state === 'approval' || state === 'blocked' || state === 'failed'
    case 'done': return state === 'done'
  }
}

export type AgentRow = { view: AgentView; key: string; state: AgentState; ts: number | null }

/** Última actividad registrada por agente (clave: nombre tal como lo escribe la auditoría). */
export function activityIndex(activity: readonly Envelope[]): Map<string, number> {
  const index = new Map<string, number>()
  for (const entry of activity) {
    if (!entry.agent) continue
    const previous = index.get(entry.agent)
    if (previous === undefined || entry.ts > previous) index.set(entry.agent, entry.ts)
  }
  return index
}

export function matchesQuery(row: AgentRow, query: string): boolean {
  const text = query.trim().toLowerCase()
  if (!text) return true
  return `${row.view.name} ${row.view.harness} ${STATE_LABEL[row.state]} ${row.view.live.paneId}`.toLowerCase().includes(text)
}

const NATIVE_ORDER: Record<string, number> = { working: 0, blocked: 1, done: 2, idle: 3 }

export function sortRows(rows: readonly AgentRow[], sort: SortKey): AgentRow[] {
  const byName = (a: AgentRow, b: AgentRow) => a.view.name.localeCompare(b.view.name)
  const compare: Record<SortKey, (a: AgentRow, b: AgentRow) => number> = {
    priority: (a, b) => RANK[a.state] - RANK[b.state] || byName(a, b),
    activity: (a, b) => (b.ts ?? 0) - (a.ts ?? 0) || RANK[a.state] - RANK[b.state] || byName(a, b),
    name: byName,
    status: (a, b) => (NATIVE_ORDER[a.view.live.status] ?? 9) - (NATIVE_ORDER[b.view.live.status] ?? 9) || byName(a, b),
  }
  return [...rows].sort(compare[sort])
}

/** Filas clasificadas (sin filtrar): base de contadores y de opciones de filtro. */
export function buildRows(agents: readonly AgentView[], links: Links, activity: readonly Envelope[]): AgentRow[] {
  const seen = activityIndex(activity)
  return agents.map(view => ({ view, key: agentKey(view), state: classify(view, links), ts: seen.get(view.name) ?? null }))
}

/** Aplica filtro de estado, arnés, workspace y búsqueda, y ordena. */
export function visibleRows(rows: readonly AgentRow[], ui: Pick<PaneUi, 'filter' | 'harness' | 'workspace' | 'query' | 'sort'>): AgentRow[] {
  const kept = rows.filter(row =>
    matchesFilter(row.state, ui.filter)
    && (ui.harness === null || row.view.harness === ui.harness)
    && (ui.workspace === null || row.view.live.workspaceId === ui.workspace)
    && matchesQuery(row, ui.query))
  return sortRows(kept, ui.sort)
}

export function harnessOptions(rows: readonly AgentRow[]): string[] {
  return [...new Set(rows.map(row => row.view.harness))].sort()
}

export function workspaceOptions(rows: readonly AgentRow[]): string[] {
  return [...new Set(rows.map(row => row.view.live.workspaceId).filter(Boolean))].sort()
}

/** Siguiente valor de un ciclo `null → a → b → … → null`. Un valor que ya no existe vuelve a `null`. */
export function cycle<T>(options: readonly T[], current: T | null): T | null {
  if (options.length === 0) return null
  if (current === null) return options[0] ?? null
  const at = options.indexOf(current)
  return at < 0 || at === options.length - 1 ? null : options[at + 1] ?? null
}

export const SORT_ORDER: readonly SortKey[] = ['priority', 'activity', 'name', 'status']
export const FILTER_ORDER: readonly StateFilter[] = ['all', 'active', 'pending', 'blocked', 'done']

export function nextOf<T>(order: readonly T[], current: T): T {
  const at = order.indexOf(current)
  return order[(at + 1) % order.length] ?? order[0] as T
}

export function filterCounts(rows: readonly AgentRow[]): Record<StateFilter, number> {
  const counts: Record<StateFilter, number> = { all: rows.length, active: 0, pending: 0, blocked: 0, done: 0 }
  for (const row of rows) {
    for (const filter of FILTER_ORDER) {
      if (filter !== 'all' && matchesFilter(row.state, filter)) counts[filter]++
    }
  }
  return counts
}

// --- Acción primaria -------------------------------------------------------------------------

export type ActionId = 'sendTask' | 'output' | 'progress' | 'reviewPlan' | 'reviewRequest' | 'resolve' | 'viewResult' | 'reviewAnswer' | 'inspect'

/** Qué hace la acción primaria: navegar (`goto`), leer logs, escribir al agente o enfocar su panel. Nunca aprueba nada. */
export type Primary = { id: ActionId; label: string; goto: { tab: Tab; key: string } | null; kind: 'draft' | 'logs' | 'goto' | 'focus' }

export function primaryAction(view: AgentView, state: AgentState, links: Links): Primary {
  const request = requestOf(view, links)
  const plan = pendingPlanOf(view, links)
  const result = resultOf(view, links)
  const toResult = result ? { tab: 'results' as Tab, key: resultKey(result) } : null
  switch (state) {
    case 'approval':
      return request
        ? { id: 'reviewRequest', label: 'Review request', goto: { tab: 'inbox', key: request.id }, kind: 'goto' }
        : { id: 'resolve', label: 'Resolve', goto: null, kind: 'focus' }
    case 'blocked':
      return request
        ? { id: 'resolve', label: 'Resolve', goto: { tab: 'inbox', key: request.id }, kind: 'goto' }
        : { id: 'resolve', label: 'Resolve', goto: null, kind: 'focus' }
    case 'planReady':
      return plan
        ? { id: 'reviewPlan', label: 'Review plan', goto: { tab: 'plans', key: plan.key }, kind: 'goto' }
        : { id: 'output', label: 'Output', goto: null, kind: 'logs' }
    case 'working': return { id: 'output', label: 'Output', goto: null, kind: 'logs' }
    case 'planning': return { id: 'progress', label: 'View progress', goto: null, kind: 'logs' }
    case 'ready': return { id: 'sendTask', label: 'Send task', goto: null, kind: 'draft' }
    case 'done':
      return toResult
        ? { id: 'viewResult', label: 'View result', goto: toResult, kind: 'goto' }
        : { id: 'output', label: 'Output', goto: null, kind: 'logs' }
    case 'reviewing':
      return toResult
        ? { id: 'reviewAnswer', label: 'Review answer', goto: toResult, kind: 'goto' }
        : { id: 'output', label: 'Output', goto: null, kind: 'logs' }
    case 'failed':
    case 'unknown':
      return { id: 'inspect', label: 'Inspect', goto: null, kind: 'logs' }
  }
}

// --- Campos agrupados (divulgación progresiva) ----------------------------------------------

export type FieldRow = { name: string; value: string; provenance: Provenance | null }
export type FieldGroup = { id: string; title: string; summary: string; rows: FieldRow[] }
export type GroupedFields = { groups: FieldGroup[]; unavailable: string[] }

/**
 * Agrupa lo conocido y recoge lo desconocido aparte: nunca se inventa un valor ni se pinta una fila `?` por campo.
 * Solo cuentan como "desconocidos" los campos que el dominio puede llenar (modelo, razonamiento, modo, sandbox,
 * aprobación y cwd); una tarea o nota ausente simplemente no se muestra.
 */
export function groupFields(view: AgentView): GroupedFields {
  const unavailable: string[] = []
  const known = (name: string, item: { value: string | null; provenance: Provenance }): FieldRow | null => {
    if (item.value === null) {
      unavailable.push(name)
      return null
    }
    return { name, value: item.value, provenance: item.provenance }
  }
  const rows = (items: (FieldRow | null)[]): FieldRow[] => items.filter((item): item is FieldRow => item !== null)

  const model = rows([known('Model', view.model), known('Reasoning', view.reasoning)])
  const mode = rows([known('Mode', view.mode), known('Sandbox', view.sandbox), known('Approval', view.approval)])
  const cwd = view.live.cwd
  if (!cwd) unavailable.push('Cwd')
  const where: FieldRow[] = [
    { name: 'Workspace', value: view.live.workspaceId || '—', provenance: 'det' },
    ...(cwd ? [{ name: 'Cwd', value: cwd, provenance: 'det' as Provenance }] : []),
  ]
  const task: FieldRow[] = [
    ...(view.task ? [{ name: 'Task', value: view.task, provenance: null }] : []),
    ...(view.note ? [{ name: 'Note', value: view.note, provenance: null }] : []),
    ...(view.run ? [{ name: 'Run', value: `${view.run.split(/[\\/]/).pop() ?? view.run}${view.runOwner === 'skill' ? ' (skill, read-only)' : ''}`, provenance: null }] : []),
  ]
  const ids: FieldRow[] = [
    { name: 'Pane', value: view.live.paneId, provenance: 'det' },
    ...(view.live.terminalId ? [{ name: 'Terminal', value: view.live.terminalId, provenance: 'det' as Provenance }] : []),
    { name: 'Source', value: view.origin === 'reg' ? 'registered (mod or skill)' : 'detected by Herdr', provenance: view.origin },
    { name: 'State', value: `${view.live.status}${view.functional ? ` / ${view.functional}` : ''}`, provenance: 'det' },
  ]
  const summarize = (list: FieldRow[]) => list.map(item => item.value).join(' · ')
  const groups: FieldGroup[] = [
    { id: 'model', title: 'Model & reasoning', summary: summarize(model), rows: model },
    { id: 'mode', title: 'Mode · sandbox · permissions', summary: summarize(mode), rows: mode },
    { id: 'where', title: 'Workspace & cwd', summary: summarize(where.slice(-1)), rows: where },
    { id: 'task', title: 'Task & activity', summary: task[0]?.value ?? '', rows: task },
    { id: 'ids', title: 'IDs & source', summary: `${view.live.paneId} · ${view.origin}`, rows: ids },
  ].filter(group => group.rows.length > 0)
  return { groups, unavailable }
}
