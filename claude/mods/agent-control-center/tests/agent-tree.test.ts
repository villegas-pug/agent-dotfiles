// Identidad y agrupación por workspace: nombre sin ids opacos, orden del árbol, colapso, búsqueda y caché de etiquetas.
// Los títulos y etiquetas de los fixtures son los que entrega Herdr 0.9.5 (verificado con `agent list`, `workspace list`, `tab list`).
import { expect, test } from 'claude-code/testing'
import type { AgentView, LiveAgent, Places } from '../types'
import { buildRows, STATE_LABEL, type Links } from '../hooks/domain/agent-list'
import {
  buildTree, cleanTitle, filterRows, groupKey, harnessName, hostWorkspace, identityOf, isGroupKey, tabText, workspaceOfGroup, workspaceText,
  type GroupEntry, type TreeEntry,
} from '../hooks/domain/agent-tree'
import { collectPlaces, hasUnknownPlace, newPlacesCache, PLACES_TTL_MS, UNKNOWN_RETRY_MS } from '../hooks/sources/places'
import { parseTabs, parseWorkspaces } from '../hooks/herdr/parse'
import { fakeDollar, newWorld } from './fake-herdr'

const PLACES: Places = {
  workspaces: { w8: { label: 'opencode', number: 2 }, wA: { label: 'agent-dotfiles', number: 3 }, wB: { label: 'piip-monorepo', number: 4 }, wF: { label: 'siger-app', number: 8 } },
  tabs: {
    'wA:t1': { label: '1', number: 1 }, 'wA:tF': { label: '2', number: 15 }, 'wB:t1': { label: '1', number: 1 },
    'wB:t3': { label: 'backend', number: 3 }, 'w8:t1': { label: '1', number: 1 }, 'wF:t4': { label: '4', number: 4 },
  },
}
const NO_LINKS: Links = { requests: [], plans: [], results: [] }

function view(paneId: string, workspaceId: string, tabId: string, harness: string, status: string, over: Partial<LiveAgent> = {}): AgentView {
  const unknown = { value: null, provenance: '?' as const }
  const live: LiveAgent = {
    harness, name: null, session: null, status, cwd: null, isFocused: false, paneId, tabId, workspaceId, terminalId: `term_${paneId}`,
    title: null, stateSeq: 1, completionSeq: 1, isScreenDetectionSkipped: false, ...over,
  }
  return {
    live, name: live.name ?? paneId, harness, origin: 'det', model: unknown, reasoning: unknown, mode: unknown, sandbox: unknown, approval: unknown,
    task: null, functional: null, note: null, run: null, runOwner: null, isOrchestrator: false, isHost: false, transcript: null,
  }
}

const rowsOf = (views: AgentView[]) => buildRows(views, NO_LINKS, [])
const groups = (entries: TreeEntry[]) => entries.filter((entry): entry is GroupEntry => entry.kind === 'group')
const labels = (entries: TreeEntry[]) => entries.map(entry => entry.kind === 'group' ? `#${entry.label}` : entry.row.view.live.paneId)
const OPEN = { collapsed: {}, isSearching: false } as const

test('identidad: alias de Herdr > título de la sesión > carpeta; el pane_id nunca gana si hay otra cosa', () => {
  const alias = identityOf(view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle', { name: 'backend', title: 'Otra cosa', cwd: 'F:\\work-space\\agent-dotfiles' }), PLACES)
  expect(alias.name).toBe('backend')
  expect(alias.isGeneric).toBe(false)
  const titled = identityOf(view('wA:p1', 'wA', 'wA:t1', 'claude', 'working', { title: 'Agent Control Center UI/UX', cwd: 'F:\\work-space\\agent-dotfiles' }), PLACES)
  expect(titled.name).toBe('Agent Control Center UI/UX')
  expect(titled.isGeneric).toBe(false)
  const folder = identityOf(view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle', { cwd: 'F:\\work-space\\agent-dotfiles' }), PLACES)
  expect(folder.name).toBe('agent-dotfiles')
  expect(folder.isGeneric).toBe(true)
  expect(identityOf(view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle'), PLACES).name).toBe('wA:p1')
})

test('identidad: los títulos por defecto del arnés se marcan como genéricos y el prefijo de OpenCode se quita', () => {
  expect(identityOf(view('wA:pN', 'wA', 'wA:tF', 'claude', 'idle', { title: 'Claude Code' }), PLACES).isGeneric).toBe(true)
  const opencode = identityOf(view('wB:p3', 'wB', 'wB:t3', 'opencode', 'idle', { title: 'OC | git-commit' }), PLACES)
  expect(opencode.name).toBe('git-commit')
  expect(opencode.isGeneric).toBe(false)
  expect(cleanTitle('OC|x')).toBe('x')
  expect(cleanTitle('Sin prefijo')).toBe('Sin prefijo')
})

test('identidad: arnés, tab y workspace salen de etiquetas reales; sin etiqueta no se inventa un tab', () => {
  const id = identityOf(view('wA:pN', 'wA', 'wA:tF', 'claude', 'idle', { title: 'x' }), PLACES)
  expect([id.harness, id.tab, id.workspace]).toEqual(['Claude', 'T2', 'agent-dotfiles'])
  expect(tabText(PLACES, 'wB:t3')).toBe('backend')
  expect(tabText(PLACES, 'wZ:t9')).toBeNull()
  expect(workspaceText(PLACES, 'wZ')).toBe('wZ')
  expect(workspaceText(PLACES, '')).toBe('—')
  expect(harnessName('opencode')).toBe('OpenCode')
  expect(harnessName('otro')).toBe('otro')
  expect(harnessName('?')).toBe('?')
})

test('árbol: el workspace actual va primero, luego los que piden atención y luego el número de Herdr', () => {
  const views = [
    view('wF:p1', 'wF', 'wF:t4', 'codex', 'idle'),
    view('wB:p1', 'wB', 'wB:t1', 'opencode', 'blocked'),
    view('w8:p1', 'w8', 'w8:t1', 'opencode', 'idle'),
    view('wA:p1', 'wA', 'wA:t1', 'claude', 'working'),
  ]
  const tree = buildTree(rowsOf(views), { ...OPEN, places: PLACES, current: 'wA' })
  expect(groups(tree).map(group => group.label)).toEqual(['agent-dotfiles', 'piip-monorepo', 'opencode', 'siger-app'])
  expect(groups(tree)[0]?.isCurrent).toBe(true)
  expect(groups(tree)[1]).toMatchObject({ attention: 1, count: 1 })
})

test('árbol: dentro de un grupo manda la urgencia y después el número de tab', () => {
  const views = [
    view('wA:p3', 'wA', 'wA:tF', 'claude', 'idle'),
    view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle'),
    view('wA:p2', 'wA', 'wA:t1', 'claude', 'blocked'),
    view('wB:p1', 'wB', 'wB:t1', 'opencode', 'idle'),
  ]
  const tree = buildTree(rowsOf(views), { ...OPEN, places: PLACES, current: 'wA' })
  expect(labels(tree)).toEqual(['#agent-dotfiles', 'wA:p2', 'wA:p1', 'wA:p3', '#piip-monorepo', 'wB:p1'])
})

test('árbol: un grupo colapsado conserva sus contadores y oculta sus agentes; la búsqueda no colapsa nada', () => {
  const views = [view('wB:p1', 'wB', 'wB:t1', 'opencode', 'blocked'), view('wB:p3', 'wB', 'wB:t3', 'opencode', 'working'), view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle')]
  const collapsed = buildTree(rowsOf(views), { places: PLACES, current: 'wA', collapsed: { wB: true }, isSearching: false })
  expect(labels(collapsed)).toEqual(['#agent-dotfiles', 'wA:p1', '#piip-monorepo'])
  expect(groups(collapsed)[1]).toMatchObject({ isCollapsed: true, count: 2, attention: 1, working: 1 })
  const searching = buildTree(rowsOf(views), { places: PLACES, current: 'wA', collapsed: { wB: true }, isSearching: true })
  expect(labels(searching)).toContain('wB:p1')
})

test('árbol: con un solo workspace no hay encabezados (no aportan y costarían una fila)', () => {
  const tree = buildTree(rowsOf([view('wZ:p1', 'wZ', 'wZ:t1', 'claude', 'idle'), view('wZ:p2', 'wZ', 'wZ:t1', 'claude', 'working')]), { ...OPEN, places: PLACES, current: null })
  expect(groups(tree)).toEqual([])
  expect(labels(tree)).toEqual(['wZ:p2', 'wZ:p1'])
  expect(buildTree([], { ...OPEN, places: PLACES, current: null })).toEqual([])
  // Un colapso guardado de un workspace único no esconde a sus agentes.
  const hidden = buildTree(rowsOf([view('wZ:p1', 'wZ', 'wZ:t1', 'claude', 'idle')]), { places: PLACES, current: null, collapsed: { wZ: true }, isSearching: false })
  expect(labels(hidden)).toEqual(['wZ:p1'])
})

test('árbol: un workspace sin etiqueta usa su id como encabezado', () => {
  const tree = buildTree(rowsOf([view('wZ:p1', 'wZ', 'wZ:t1', 'claude', 'idle'), view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle')]), { ...OPEN, places: PLACES, current: 'wA' })
  expect(groups(tree).map(group => group.label)).toEqual(['agent-dotfiles', 'wZ'])
})

test('claves de grupo: no chocan con las de agentes y se invierten', () => {
  expect(isGroupKey(groupKey('wA'))).toBe(true)
  expect(isGroupKey('term_661f978af368a4')).toBe(false)
  expect(workspaceOfGroup(groupKey('wA'))).toBe('wA')
})

test('búsqueda: encuentra por nombre, arnés, workspace, tab y estado', () => {
  const rows = rowsOf([
    view('wA:p1', 'wA', 'wA:t1', 'claude', 'working', { title: 'Agent Control Center UI/UX' }),
    view('wB:p3', 'wB', 'wB:t3', 'opencode', 'idle', { title: 'OC | git-commit' }),
  ])
  const find = (query: string) => filterRows(rows, { filter: 'all', query }, PLACES, row => STATE_LABEL[row.state]).map(row => row.view.live.paneId)
  expect(find('control center')).toEqual(['wA:p1'])
  expect(find('piip')).toEqual(['wB:p3'])
  expect(find('backend')).toEqual(['wB:p3'])
  expect(find('opencode')).toEqual(['wB:p3'])
  expect(find('working')).toEqual(['wA:p1'])
  expect(find('')).toEqual(['wA:p1', 'wB:p3'])
})

test('workspace actual: el del panel anfitrión, no el que tiene el foco', () => {
  const views = [view('wA:p1', 'wA', 'wA:t1', 'claude', 'working', { isFocused: false }), view('wB:p1', 'wB', 'wB:t1', 'opencode', 'idle', { isFocused: true })]
  expect(hostWorkspace(views, 'wA:p1')).toBe('wA')
  expect(hostWorkspace(views, 'w9:p9')).toBeNull()
  expect(hostWorkspace(views, null)).toBeNull()
})

test('parseo de etiquetas: usa label y number reales e ignora entradas sin id o sin etiqueta', () => {
  const workspaces = parseWorkspaces([
    { workspace_id: 'wA', label: 'agent-dotfiles', number: 3, focused: true },
    { workspace_id: 'wX', number: 9 },
    { label: 'sin-id', number: 1 },
    null,
  ])
  expect(workspaces).toEqual({ wA: { label: 'agent-dotfiles', number: 3 } })
  expect(parseTabs([{ tab_id: 'wA:tF', workspace_id: 'wA', label: '2', number: 15 }])).toEqual({ 'wA:tF': { label: '2', number: 15 } })
  expect(parseTabs('no es lista')).toEqual({})
})

// --- Caché de etiquetas -----------------------------------------------------------------------------

const WORLD_PLACES = {
  workspaces: [{ workspace_id: 'wA', label: 'agent-dotfiles', number: 3 }],
  tabs: [{ tab_id: 'wA:t1', workspace_id: 'wA', label: '1', number: 1 }],
}
const callsOf = (world: ReturnType<typeof newWorld>) => world.calls.filter(call => call[1] === 'list' && (call[0] === 'workspace' || call[0] === 'tab')).length

test('etiquetas: se piden una vez y se reutilizan hasta que vence el TTL', async () => {
  const world = newWorld([])
  Object.assign(world, WORLD_PLACES)
  const { $ } = fakeDollar(world)
  const cache = newPlacesCache()
  const live = [view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle').live]
  const first = await collectPlaces($, cache, live, 100_000)
  expect(first.workspaces['wA']?.label).toBe('agent-dotfiles')
  expect(callsOf(world)).toBe(2)
  await collectPlaces($, cache, live, 100_000 + PLACES_TTL_MS - 1)
  expect(callsOf(world)).toBe(2)
  await collectPlaces($, cache, live, 100_000 + PLACES_TTL_MS)
  expect(callsOf(world)).toBe(4)
})

test('etiquetas: un id desconocido refresca antes del TTL, pero no más de una vez por intervalo', async () => {
  const world = newWorld([])
  Object.assign(world, WORLD_PLACES)
  const { $ } = fakeDollar(world)
  const cache = newPlacesCache()
  const known = view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle').live
  const stranger = view('wQ:p1', 'wQ', 'wQ:t1', 'claude', 'idle').live
  await collectPlaces($, cache, [known], 100_000)
  expect(hasUnknownPlace(cache.places, [known])).toBe(false)
  expect(hasUnknownPlace(cache.places, [known, stranger])).toBe(true)
  await collectPlaces($, cache, [known, stranger], 100_000 + UNKNOWN_RETRY_MS - 1)
  expect(callsOf(world)).toBe(2)
  await collectPlaces($, cache, [known, stranger], 100_000 + UNKNOWN_RETRY_MS)
  expect(callsOf(world)).toBe(4)
  // El id sigue sin etiqueta: no se vuelve a preguntar hasta que pase otro intervalo.
  await collectPlaces($, cache, [known, stranger], 100_000 + UNKNOWN_RETRY_MS + 1)
  expect(callsOf(world)).toBe(4)
})

test('etiquetas: si Herdr no las entrega se conservan las anteriores y no se reintenta de inmediato', async () => {
  const world = newWorld([])
  Object.assign(world, WORLD_PLACES)
  const { $ } = fakeDollar(world)
  const cache = newPlacesCache()
  const live = [view('wA:p1', 'wA', 'wA:t1', 'claude', 'idle').live]
  await collectPlaces($, cache, live, 100_000)
  delete world.workspaces
  delete world.tabs
  const kept = await collectPlaces($, cache, live, 100_000 + PLACES_TTL_MS)
  expect(kept.workspaces['wA']?.label).toBe('agent-dotfiles')
  expect(kept.tabs['wA:t1']?.label).toBe('1')
  const before = callsOf(world)
  await collectPlaces($, cache, live, 100_000 + PLACES_TTL_MS + 1)
  expect(callsOf(world)).toBe(before)
})
