// Identidad y agrupación de agentes por workspace. Puro (sin $): solo consume la fotografía del monitor.
// Todo lo que se muestra sale de datos verificables de Herdr (alias, título de la terminal, cwd, etiquetas de
// workspace y tab); el `pane_id` nunca es el nombre principal y no se inventa ningún rol ni tarea.
import type { AgentView, PaneUi, Places, Snapshot, StateFilter } from '../../types'
import { baseName } from '../util'
import { buildRows, isAttention, matchesFilter, rankOf, STATE_LABEL, type AgentRow } from './agent-list'

const HARNESS_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', kimi: 'Kimi' }

/** Nombre del arnés tal como se escribe en pantalla; un arnés desconocido se muestra tal cual. */
export function harnessName(harness: string): string {
  return HARNESS_NAMES[harness] ?? (harness === '?' || harness === '' ? '?' : harness)
}

/** Títulos que el propio arnés pone cuando la sesión aún no tiene nombre: no describen ninguna tarea. */
const GENERIC_TITLES = new Set(['claude code', 'claude', 'codex', 'opencode', 'kimi'])

/** Quita el prefijo con que OpenCode rotula sus títulos (`OC | tarea`): ya lo dice la columna del arnés. */
export function cleanTitle(title: string): string {
  return title.replace(/^OC\s*\|\s*/, '').trim()
}

export type Identity = {
  /** Texto principal de la fila: alias de Herdr, título de la sesión o carpeta de trabajo. */
  name: string
  /** El nombre no describe una tarea (título por defecto del arnés o carpeta): se atenúa. */
  isGeneric: boolean
  harness: string
  /** `T1` si la etiqueta del tab es numérica; si el usuario la renombró, la etiqueta tal cual. Null si no se conoce. */
  tab: string | null
  workspace: string
}

export function tabText(places: Places, tabId: string): string | null {
  const label = places.tabs[tabId]?.label
  if (!label) return null
  return /^\d+$/.test(label) ? `T${label}` : label
}

/** Etiqueta del workspace; si Herdr no la entrega, su id (opaco pero real) y nunca vacío. */
export function workspaceText(places: Places, workspaceId: string): string {
  return places.workspaces[workspaceId]?.label ?? (workspaceId || '—')
}

export function identityOf(view: AgentView, places: Places): Identity {
  const { live } = view
  const title = live.title ? cleanTitle(live.title) : ''
  const folder = live.cwd ? baseName(live.cwd) : ''
  const alias = live.name ?? ''
  const name = alias || title || folder || live.paneId
  const isGeneric = !alias && (title === '' || GENERIC_TITLES.has(title.toLowerCase()))
  return {
    name,
    isGeneric,
    harness: harnessName(view.harness),
    tab: tabText(places, live.tabId),
    workspace: workspaceText(places, live.workspaceId),
  }
}

/** Workspace de la sesión anfitriona (el panel de `HERDR_PANE_ID`); null si no se puede determinar. */
export function hostWorkspace(agents: readonly AgentView[], hostPane: string | null): string | null {
  if (hostPane === null) return null
  const host = agents.find(view => view.live.paneId === hostPane)
  return host && host.live.workspaceId !== '' ? host.live.workspaceId : null
}

// --- Árbol -------------------------------------------------------------------------------------

export type GroupEntry = {
  kind: 'group'
  key: string
  workspaceId: string
  label: string
  isCurrent: boolean
  isCollapsed: boolean
  /** Agentes del grupo (también los que un colapso oculta). */
  count: number
  /** Agentes que piden una decisión o están bloqueados, fallidos o con plan listo. */
  attention: number
  working: number
}

export type AgentEntry = { kind: 'agent'; key: string; row: AgentRow }
export type TreeEntry = GroupEntry | AgentEntry

export const groupKey = (workspaceId: string): string => `group:${workspaceId}`
export const isGroupKey = (key: string): boolean => key.startsWith('group:')
export const workspaceOfGroup = (key: string): string => key.slice('group:'.length)

const LAST = Number.MAX_SAFE_INTEGER

/** Texto que busca la búsqueda: nombre, arnés, workspace, tab y estado (el estado lo pone el llamador). */
export function matchesEntryQuery(row: AgentRow, places: Places, query: string, stateLabel: string): boolean {
  const text = query.trim().toLowerCase()
  if (!text) return true
  const id = identityOf(row.view, places)
  return `${id.name} ${id.harness} ${id.workspace} ${id.tab ?? ''} ${stateLabel}`.toLowerCase().includes(text)
}

export type TreeOptions = {
  places: Places
  /** Workspace de la sesión anfitriona. */
  current: string | null
  /** Colapso explícito por workspace; ausente = expandido. */
  collapsed: Readonly<Record<string, boolean>>
  /** Con una búsqueda activa no se colapsa nada: los resultados no se esconden. */
  isSearching: boolean
}

/**
 * Árbol plano de entradas en el orden en que se dibuja: encabezado de workspace y, si está expandido, sus agentes.
 * Orden de grupos: el actual, luego los que tienen algo que atender, luego el número que Herdr les da.
 * Orden dentro del grupo: urgencia, número de tab y nombre.
 * Con un único workspace no hay encabezados: no aportan nada y costarían una fila de la lista.
 */
export function buildTree(rows: readonly AgentRow[], opts: TreeOptions): TreeEntry[] {
  const { places, current, collapsed, isSearching } = opts
  const byWorkspace = new Map<string, AgentRow[]>()
  for (const row of rows) {
    const id = row.view.live.workspaceId
    const bucket = byWorkspace.get(id)
    if (bucket) bucket.push(row)
    else byWorkspace.set(id, [row])
  }
  const numberOf = (workspaceId: string) => places.workspaces[workspaceId]?.number ?? LAST
  const tabNumber = (row: AgentRow) => places.tabs[row.view.live.tabId]?.number ?? LAST
  const attentionOf = (list: readonly AgentRow[]) => list.filter(row => isAttention(row.state)).length

  const workspaces = [...byWorkspace.keys()].sort((a, b) => {
    const rowsA = byWorkspace.get(a) ?? []
    const rowsB = byWorkspace.get(b) ?? []
    return Number(b === current) - Number(a === current)
      || Number(attentionOf(rowsB) > 0) - Number(attentionOf(rowsA) > 0)
      || numberOf(a) - numberOf(b)
      || workspaceText(places, a).localeCompare(workspaceText(places, b))
  })

  const hasHeaders = workspaces.length > 1
  const entries: TreeEntry[] = []
  for (const workspaceId of workspaces) {
    const list = [...(byWorkspace.get(workspaceId) ?? [])].sort((a, b) =>
      rankOf(a.state) - rankOf(b.state)
      || tabNumber(a) - tabNumber(b)
      || identityOf(a.view, places).name.localeCompare(identityOf(b.view, places).name))
    const isCollapsed = hasHeaders && !isSearching && collapsed[workspaceId] === true
    if (hasHeaders) {
      entries.push({
        kind: 'group',
        key: groupKey(workspaceId),
        workspaceId,
        label: workspaceText(places, workspaceId),
        isCurrent: workspaceId === current,
        isCollapsed,
        count: list.length,
        attention: attentionOf(list),
        working: list.filter(row => row.state === 'working').length,
      })
    }
    if (!isCollapsed) for (const row of list) entries.push({ kind: 'agent', key: row.key, row })
  }
  return entries
}

/** Filas visibles tras el filtro de estado y la búsqueda (sin orden: lo pone `buildTree`). */
export function filterRows(
  rows: readonly AgentRow[],
  ui: { filter: StateFilter; query: string },
  places: Places,
  stateLabel: (row: AgentRow) => string,
): AgentRow[] {
  return rows.filter(row => matchesFilter(row.state, ui.filter) && matchesEntryQuery(row, places, ui.query, stateLabel(row)))
}

/** Entradas visibles de la pestaña Agents: filtro de estado y búsqueda, y después agrupación por workspace. */
export function agentEntries(snap: Snapshot, ui: Pick<PaneUi, 'filter' | 'query' | 'collapsed'>): TreeEntry[] {
  const links = { requests: snap.requests, plans: snap.plans, results: snap.results }
  const rows = filterRows(buildRows(snap.agents, links, snap.activity), ui, snap.places, row => STATE_LABEL[row.state])
  return buildTree(rows, {
    places: snap.places,
    current: hostWorkspace(snap.agents, snap.hostPane),
    collapsed: ui.collapsed,
    isSearching: ui.query.trim() !== '',
  })
}
