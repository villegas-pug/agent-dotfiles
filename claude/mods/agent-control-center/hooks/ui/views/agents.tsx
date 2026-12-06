// Pestaña Agents: la lista es la protagonista (una línea por agente); el detalle se despliega bajo demanda.
// Filtros por estado, arnés y workspace, búsqueda por nombre y orden por prioridad, actividad, nombre o estado.
import type { AgentView } from '../../../types'
import {
  agentKey, buildRows, filterCounts, FILTER_ORDER, groupFields, harnessOptions, primaryAction, STATE_LABEL, visibleRows, workspaceOptions,
  type AgentRow, type Links, type Primary,
} from '../../domain/agent-list'
import { clip, formatAge, padEnd } from '../../util'
import type { ActionItem, ActionSet } from '../action-bar'
import { groupSections, metadataUnavailable } from '../disclosure'
import { listDetail } from '../list-detail'
import { STATE_SHORT, stateColor, stateGlyph } from '../palette'
import { later, type Ctx, type Tree } from '../sections'

const FILTER_LABEL = { all: 'All', active: 'Active', pending: 'Pending', blocked: 'Blocked', done: 'Done' } as const
const SORT_LABEL = { priority: 'Prio', activity: 'Activity', name: 'Name', status: 'Status' } as const

/** Anchos de columna según el ancho de la lista (etiquetas cortas en listas estrechas). */
function columns(width: number) {
  const isWide = width >= 70
  const harness = isWide ? 9 : 8
  const state = isWide ? 17 : 9
  const age = isWide ? 4 : 3
  return { isWide, harness, state, age, name: Math.max(8, width - 3 - 1 - harness - 1 - state - 1 - age) }
}

function head(_ctx: Ctx, width: number): string {
  const c = columns(width)
  return `   ${padEnd('NAME', c.name)} ${padEnd('HARNESS', c.harness)} ${padEnd('STATE', c.state)} AGE`
}

function row(ctx: Ctx, r: AgentRow, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, act, vm } = ctx
  const c = columns(width)
  const view = r.view
  const tags = `${view.isOrchestrator ? ' ★' : ''}${view.isHost ? ' ◂you' : ''}`
  const color = stateColor(p, r.state)
  const label = c.isWide ? STATE_LABEL[r.state] : STATE_SHORT[r.state]
  return (
    <Button key={`agent:${r.key}`} plain onPress={later(() => act.select('agents', r.key))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸' : ' '}</Text>
        <Text color={color}>{`${stateGlyph(r.state)} `}</Text>
        <Text color={p.text} bold={isSelected}>{padEnd(view.name, c.name - tags.length)}</Text>
        <Text color={p.accent}>{view.isOrchestrator ? ' ★' : ''}</Text>
        <Text color={p.muted}>{view.isHost ? ' ◂you' : ''}</Text>
        <Text color={p.muted}>{` ${padEnd(view.harness, c.harness)} `}</Text>
        <Text color={color}>{padEnd(label, c.state)}</Text>
        <Text color={p.muted}>{` ${r.ts === null ? '–' : formatAge(r.ts, vm.now)}`}</Text>
      </Text>
    </Button>
  )
}

function toolbar(ctx: Ctx, all: readonly AgentRow[]): Tree {
  const { Box, Text, Button, Input } = ctx.ui
  const { p, pui, fx, cols } = ctx
  if (pui.isSearching) {
    return (
      <Box flexDirection="row" columnGap={1}>
        <Input key="search" label="⌕" placeholder="name, harness or state" value={pui.query} submitLabel="ok" autoFocus onInput={value => void fx.ui.setQuery(value)} onSubmit={() => undefined} />
        <Button key="search-close" dimColor onPress={later(fx.ui.toggleSearch)}>✕</Button>
      </Box>
    )
  }
  const counts = filterCounts(all)
  const harnesses = harnessOptions(all)
  const workspaces = workspaceOptions(all)
  const hasChips = cols >= 78
  return (
    <Box flexDirection="row" columnGap={1}>
      <Button key="search" hotkey="/" dimColor onPress={later(fx.ui.toggleSearch)}>⌕</Button>
      {hasChips
        ? FILTER_ORDER.map(filter => {
            const isActive = pui.filter === filter
            const n = counts[filter]
            const text = filter === 'all' || n === 0 ? FILTER_LABEL[filter] : `${FILTER_LABEL[filter]} ${n}`
            const tone = (filter === 'pending' || filter === 'blocked') && n > 0 ? p.modified : p.text
            return (
              <Button key={`flt:${filter}`} plain onPress={later(() => fx.ui.setFilter(filter))}>
                {isActive ? <Text backgroundColor={p.accent} color="#0B0E14" bold>{` ${text} `}</Text> : <Text color={tone}>{text}</Text>}
              </Button>
            )
          })
        : <Button key="flt-cycle" plain onPress={later(fx.ui.cycleFilter)}><Text color={pui.filter === 'all' ? p.text : p.accent}>{`State: ${FILTER_LABEL[pui.filter]} ▸`}</Text></Button>}
      {harnesses.length > 1
        ? <Button key="flt-harness" plain onPress={later(fx.ui.cycleHarness)}><Text color={pui.harness ? p.accent : p.muted}>{`${pui.harness ?? 'Harness'} ▸`}</Text></Button>
        : null}
      {workspaces.length > 1 && cols >= 90
        ? <Button key="flt-workspace" plain onPress={later(fx.ui.cycleWorkspace)}><Text color={pui.workspace ? p.accent : p.muted}>{`${pui.workspace ?? 'Workspace'} ▸`}</Text></Button>
        : null}
      <Button key="sort" hotkey="s" plain onPress={later(fx.ui.cycleSort)}><Text color={p.muted}>{`↕ ${SORT_LABEL[pui.sort]}`}</Text></Button>
    </Box>
  )
}

function strip(ctx: Ctx, r: AgentRow): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  return (
    <Text wrap="truncate-end">
      <Text color={stateColor(p, r.state)}>{`${stateGlyph(r.state)} `}</Text>
      <Text color={p.text} bold>{r.view.name}</Text>
      <Text color={p.accent}>{r.view.isOrchestrator ? ' ★' : ''}</Text>
      <Text color={p.muted}>{` · ${r.view.harness} · ${STATE_LABEL[r.state]}${r.view.isHost ? ' · this session' : ''}`}</Text>
    </Text>
  )
}

/** Ejecuta la acción primaria: navega, lee o abre un borrador. Nunca aprueba ni responde por su cuenta. */
function runPrimary(ctx: Ctx, key: string, primary: Primary): () => Promise<unknown> {
  const { act, fx } = ctx
  switch (primary.kind) {
    case 'goto': return () => (primary.goto ? fx.ui.goTo(primary.goto.tab, primary.goto.key) : act.focus(key))
    case 'logs': return () => act.showLogs(key)
    case 'draft': return () => act.startDraft('message', key)
    case 'focus': return () => act.focus(key)
  }
}

function actions(ctx: Ctx, r: AgentRow, links: Links): ActionSet {
  const { act, vm } = ctx
  const view: AgentView = r.view
  const key = agentKey(view)
  const primary = primaryAction(view, r.state, links)
  const orchestrator = vm.snap?.orchestrator
  const quick: ActionItem[] = [
    ...(primary.kind === 'focus' ? [] : [{ key: 'focus', label: '⇥ Focus', hotkey: 'f', run: () => act.focus(key) }]),
    ...(primary.id === 'sendTask' ? [] : [{ key: 'message', label: '✉ Message', hotkey: 'm', run: () => act.startDraft('message', key) }]),
    ...(primary.kind === 'logs' ? [] : [{ key: 'logs', label: '≡ Output', hotkey: 'l', run: () => act.showLogs(key) }]),
  ]
  const menu: ActionItem[] = [
    ...(view.live.status === 'working' ? [{ key: 'interrupt', label: '⏹ Interrupt', hotkey: 'i', tone: 'warn' as const, run: () => act.requestInterrupt(key) }] : []),
    ...(view.isOrchestrator
      ? [{ key: 'orch-clear', label: '☆ Clear orchestrator', run: act.clearOrchestrator }]
      : view.isHost ? [] : [{ key: 'orch-set', label: '★ Orchestrator', hotkey: 'o', run: () => act.setOrchestrator(key) }]),
    ...(orchestrator && !view.isOrchestrator ? [{ key: 'ask', label: '? Ask orchestrator', hotkey: 'a', run: () => act.startDraft('ask', key) }] : []),
  ]
  return { primary: { key: `primary:${primary.id}`, label: primary.label, tone: 'primary', run: runPrimary(ctx, key, primary) }, quick, menu }
}

function detail(ctx: Ctx, r: AgentRow, width: number): Tree[] {
  const grouped = groupFields(r.view)
  return [...groupSections(ctx, 'agents', grouped.groups, width), metadataUnavailable(ctx, 'agents', grouped.unavailable, width)]
}

function viewer(ctx: Ctx, r: AgentRow): { title: string; body: Tree } {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  const grouped = groupFields(r.view)
  const lines = (name: string, value: string, provenance: string | null) => (
    <Text wrap="wrap">
      <Text color={p.muted}>{`  ${padEnd(name, 11)}`}</Text>
      <Text color={p.text}>{value}</Text>
      {provenance ? <Text color={p.muted} dimColor>{`  ${provenance}`}</Text> : null}
    </Text>
  )
  return {
    title: `${stateGlyph(r.state)} ${r.view.name} · ${r.view.harness} · ${STATE_LABEL[r.state]}`,
    body: (
      <Box flexDirection="column">
        {grouped.groups.map(group => (
          <Box flexDirection="column">
            <Text color={p.accent}>{group.title}</Text>
            {group.rows.map(item => lines(item.name, item.value, item.provenance))}
          </Box>
        ))}
        {grouped.unavailable.length > 0
          ? (
              <Box flexDirection="column">
                <Text color={p.muted}>{`Metadata unavailable (${grouped.unavailable.length})`}</Text>
                {grouped.unavailable.map(name => lines(name, '?', '?'))}
              </Box>
            )
          : null}
      </Box>
    ),
  }
}

export function agentsView(ctx: Ctx): Tree {
  const { Text } = ctx.ui
  const { p, vm, pui } = ctx
  const snap = vm.snap
  const agents = snap?.agents ?? []
  if (!snap || agents.length === 0) {
    return <Text color={p.muted}>{snap?.error ? 'Herdr is not reachable from this session.' : 'No agents in Herdr yet. Use + New to create some.'}</Text>
  }
  const links: Links = { requests: snap.requests, plans: snap.plans, results: snap.results }
  const all = buildRows(agents, links, snap.activity)
  const rows = visibleRows(all, pui)
  return listDetail<AgentRow>(ctx, {
    tab: 'agents',
    items: rows,
    total: all.length,
    keyOf: r => r.key,
    head,
    toolbar: toolbar(ctx, all),
    row,
    strip,
    actions: (c, r) => actions(c, r, links),
    detail,
    viewer,
    empty: `No agents match the filters (${clip(pui.query, 20) || FILTER_LABEL[pui.filter]}). Clear them to see all ${all.length}.`,
  })
}

