// Lista de agentes: clasificación total, filtros, búsqueda, orden, acción primaria y campos agrupados.
import { expect, test } from 'claude-code/testing'
import type { AgentView, Envelope, InboxRequest, LiveAgent, PlanDoc, ResultItem } from '../types'
import {
  buildRows, classify, cycle, filterCounts, groupFields, matchesFilter, primaryAction, sortRows, visibleRows, type AgentState, type Links,
} from '../hooks/domain/agent-list'

function view(name: string, status: string, over: Partial<AgentView> = {}, live: Partial<LiveAgent> = {}): AgentView {
  const unknown = { value: null, provenance: '?' as const }
  return {
    live: {
      harness: 'claude', name, session: null, status, cwd: null, isFocused: false, paneId: `p-${name}`, tabId: 't', workspaceId: 'w1',
      terminalId: `t-${name}`, title: null, stateSeq: 1, completionSeq: 1, isScreenDetectionSkipped: false, ...live,
    },
    name, harness: 'claude', origin: 'det', model: unknown, reasoning: unknown, mode: unknown, sandbox: unknown, approval: unknown,
    task: null, functional: null, note: null, run: null, runOwner: null, isOrchestrator: false, isHost: false, transcript: null, ...over,
  }
}

const NO_LINKS: Links = { requests: [], plans: [], results: [] }

function plan(agent: AgentView, status: PlanDoc['status'] = 'pending'): PlanDoc {
  return { key: agent.live.terminalId, agent: agent.name, harness: 'claude', model: null, task: null, versions: [], status, comments: [] }
}

function request(agent: AgentView): InboxRequest {
  return {
    id: `${agent.live.terminalId}:1`, agent: agent.name, harness: 'claude', paneId: agent.live.paneId, terminalId: agent.live.terminalId,
    workspaceId: 'w1', seq: 1, fingerprint: 'f', rule: null, kind: 'permission', question: 'q', detail: [], options: [], screen: '', ts: 1, withheld: null,
  }
}

test('clasificación: es total y respeta la prioridad del bloqueo nativo', () => {
  expect(classify(view('a', 'blocked'), NO_LINKS)).toBe('approval')
  expect(classify(view('a', 'blocked', { functional: 'Working' }), NO_LINKS)).toBe('approval')
  expect(classify(view('a', 'idle'), NO_LINKS)).toBe('ready')
  expect(classify(view('a', 'working'), NO_LINKS)).toBe('working')
  expect(classify(view('a', 'done'), NO_LINKS)).toBe('done')
  expect(classify(view('a', 'weird'), NO_LINKS)).toBe('unknown')
  for (const functional of ['Ready', 'Working', 'Planning', 'Reviewing', 'Completed', 'Blocked', 'Failed', 'Unknown', 'Algo nuevo']) {
    expect(typeof classify(view('a', 'idle', { functional }), NO_LINKS)).toBe('string')
  }
  expect(classify(view('a', 'idle', { functional: 'Failed' }), NO_LINKS)).toBe('failed')
  expect(classify(view('a', 'idle', { functional: 'Reviewing' }), NO_LINKS)).toBe('reviewing')
})

test('clasificación: un plan pendiente de ese terminal (no de otro) marca Plan ready', () => {
  const a = view('a', 'idle')
  const b = view('b', 'idle')
  const links: Links = { ...NO_LINKS, plans: [plan(a)] }
  expect(classify(a, links)).toBe('planReady')
  expect(classify(b, links)).toBe('ready')
  expect(classify(a, { ...NO_LINKS, plans: [plan(a, 'approved')] })).toBe('ready')
})

test('filtros: pendientes = decisión del usuario; bloqueados incluyen aprobación, bloqueo y fallo', () => {
  const states: AgentState[] = ['approval', 'blocked', 'failed', 'planReady', 'working', 'planning', 'reviewing', 'done', 'ready', 'unknown']
  const pick = (filter: Parameters<typeof matchesFilter>[1]) => states.filter(state => matchesFilter(state, filter))
  expect(pick('pending')).toEqual(['approval', 'planReady'])
  expect(pick('blocked')).toEqual(['approval', 'blocked', 'failed'])
  expect(pick('active')).toEqual(['working', 'planning', 'reviewing'])
  expect(pick('done')).toEqual(['done'])
  expect(pick('all').length).toBe(states.length)
})

test('lista: filtros combinados, búsqueda por nombre y orden por prioridad', () => {
  const agents = [
    view('zeta', 'idle'), view('alpha', 'working'), view('beta', 'blocked'), view('gamma', 'idle', { harness: 'codex' }),
    view('delta', 'done'),
  ]
  const rows = buildRows(agents, NO_LINKS, [])
  const base = { filter: 'all', harness: null, workspace: null, query: '', sort: 'priority' } as const
  expect(visibleRows(rows, base).map(r => r.view.name)).toEqual(['beta', 'alpha', 'delta', 'gamma', 'zeta'])
  expect(visibleRows(rows, { ...base, filter: 'blocked' }).map(r => r.view.name)).toEqual(['beta'])
  expect(visibleRows(rows, { ...base, harness: 'codex' }).map(r => r.view.name)).toEqual(['gamma'])
  expect(visibleRows(rows, { ...base, query: 'ALP' }).map(r => r.view.name)).toEqual(['alpha'])
  expect(visibleRows(rows, { ...base, sort: 'name' }).map(r => r.view.name)).toEqual(['alpha', 'beta', 'delta', 'gamma', 'zeta'])
  expect(visibleRows(rows, { ...base, workspace: 'w9' })).toEqual([])
})

test('lista: orden por actividad usa la última entrada de auditoría del agente', () => {
  const agents = [view('a', 'idle'), view('b', 'idle')]
  const activity = [
    { schema: 'acc/v1', kind: 'event', ts: 100, agent: 'a', pane_id: null, workspace_id: null, event: 'x', data: null },
    { schema: 'acc/v1', kind: 'event', ts: 900, agent: 'b', pane_id: null, workspace_id: null, event: 'x', data: null },
  ] as Envelope[]
  const rows = buildRows(agents, NO_LINKS, activity)
  expect(sortRows(rows, 'activity').map(r => r.view.name)).toEqual(['b', 'a'])
})

test('contadores de filtro y ciclo de opciones', () => {
  const rows = buildRows([view('a', 'working'), view('b', 'blocked'), view('c', 'idle')], NO_LINKS, [])
  expect(filterCounts(rows)).toEqual({ all: 3, active: 1, pending: 1, blocked: 1, done: 0 })
  expect(cycle(['claude', 'codex'], null)).toBe('claude')
  expect(cycle(['claude', 'codex'], 'claude')).toBe('codex')
  expect(cycle(['claude', 'codex'], 'codex')).toBeNull()
  expect(cycle(['claude'], 'ya-no-existe')).toBeNull()
  expect(cycle([], null)).toBeNull()
})

test('acción primaria: según el estado y sin lógica de aprobación', () => {
  const a = view('a', 'idle')
  const ready = primaryAction(a, 'ready', NO_LINKS)
  expect([ready.label, ready.kind]).toEqual(['Send task', 'draft'])
  expect(primaryAction(a, 'working', NO_LINKS).label).toBe('Output')
  expect(primaryAction(a, 'planning', NO_LINKS).label).toBe('View progress')
  expect(primaryAction(a, 'failed', NO_LINKS).label).toBe('Inspect')
  expect(primaryAction(a, 'unknown', NO_LINKS).label).toBe('Inspect')
  // Aprobación: navega al Inbox con ESA solicitud; sin solicitud, enfoca el panel.
  const withRequest = primaryAction(a, 'approval', { ...NO_LINKS, requests: [request(a), request(view('b', 'blocked'))] })
  expect(withRequest.goto).toEqual({ tab: 'inbox', key: `${a.live.terminalId}:1` })
  expect(primaryAction(a, 'approval', NO_LINKS).kind).toBe('focus')
  // Plan listo: navega a Plans con la clave del terminal.
  expect(primaryAction(a, 'planReady', { ...NO_LINKS, plans: [plan(a)] }).goto).toEqual({ tab: 'plans', key: a.live.terminalId })
})

test('acción primaria: Completed y Reviewing van a Results solo si hay ejecución registrada; si no, Output', () => {
  const registered = view('r', 'idle', { run: 'run-1', functional: 'Completed' })
  const item = { dir: '/s/run-1', run: 'run-1', agent: 'r' } as ResultItem
  expect(primaryAction(registered, 'done', { ...NO_LINKS, results: [item] }).goto?.tab).toBe('results')
  expect(primaryAction(registered, 'done', NO_LINKS).label).toBe('Output')
  expect(primaryAction(registered, 'reviewing', { ...NO_LINKS, results: [item] }).label).toBe('Review answer')
  // Otro agente con el mismo nombre pero sin esa ejecución no hereda el resultado.
  const other = view('r', 'idle', { run: 'run-2', functional: 'Completed' })
  expect(primaryAction(other, 'done', { ...NO_LINKS, results: [item] }).goto).toBeNull()
})

test('campos: lo desconocido se agrupa aparte y nunca genera filas con ?', () => {
  const grouped = groupFields(view('a', 'idle'))
  expect(grouped.unavailable).toEqual(['Model', 'Reasoning', 'Mode', 'Sandbox', 'Approval', 'Cwd'])
  expect(grouped.groups.some(group => group.rows.some(row => row.value === '?'))).toBe(false)
  expect(grouped.groups.map(group => group.id)).toEqual(['where', 'ids'])

  const known = groupFields(view('b', 'idle', {
    model: { value: 'opus', provenance: 'inf' }, reasoning: { value: 'high', provenance: 'inf' },
    mode: { value: 'Plan', provenance: 'reg' }, sandbox: { value: 'read-only', provenance: 'reg' }, approval: { value: 'Default', provenance: 'reg' },
    task: 'Auditar', run: 'C:\\runs\\run-1',
  }, { cwd: 'F:\\repo' }))
  expect(known.unavailable).toEqual([])
  expect(known.groups.map(group => group.id)).toEqual(['model', 'mode', 'where', 'task', 'ids'])
  expect(known.groups[0]?.summary).toBe('opus · high')
})
