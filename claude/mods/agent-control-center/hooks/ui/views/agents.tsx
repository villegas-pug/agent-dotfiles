// Pestaña Agents: árbol por workspace de Herdr (una línea por agente) con el detalle bajo demanda.
// El nombre de cada agente sale de datos verificables (alias, título de la sesión, carpeta); el workspace y el tab
// llevan la etiqueta que el usuario ve en Herdr. Los ids técnicos (`w8:p1`) solo aparecen en Detalles.
import type { AgentView, Places } from '../../../types'
import {
  agentKey, buildRows, filterCounts, FILTER_ORDER, groupFields, primaryAction, STATE_LABEL,
  type AgentRow, type Links, type Primary,
} from '../../domain/agent-list'
import { agentEntries, identityOf, type AgentEntry, type GroupEntry, type TreeEntry } from '../../domain/agent-tree'
import { clip, padEnd } from '../../util'
import type { ActionItem, ActionSet } from '../action-bar'
import { groupSections, metadataUnavailable } from '../disclosure'
import { listDetail } from '../list-detail'
import { STATE_SHORT, stateColor, stateGlyph } from '../palette'
import { later, type Ctx, type Tree } from '../sections'

const FILTER_LABEL = { all: 'All', active: 'Active', pending: 'Pending', blocked: 'Blocked', done: 'Done' } as const
const NO_PLACES: Places = { workspaces: {}, tabs: {} }

const placesOf = (ctx: Ctx): Places => ctx.vm.snap?.places ?? NO_PLACES
const isAgent = (entry: TreeEntry): entry is AgentEntry => entry.kind === 'agent'

/** Anchos de columna según el ancho de la lista (etiquetas de estado cortas en listas estrechas). */
function columns(width: number) {
  const isWide = width >= 70
  const harness = 8
  const tab = 4
  const state = isWide ? 17 : 9
  // marca de selección (1) + glifo y espacio (2) + arnés + espacio + tab + espacio + nombre + espacio + estado
  return { isWide, harness, tab, state, name: Math.max(8, width - (1 + 2 + harness + 1 + tab + 1 + 1 + state)) }
}

function head(_ctx: Ctx, width: number): string {
  const c = columns(width)
  return `   ${padEnd('HARNESS', c.harness)} ${padEnd('TAB', c.tab)} ${padEnd('AGENT', c.name)} STATE`
}

/** «3 agents · ■ 1 · ● 1»: cuántos hay y qué pide atención o trabaja (la forma acompaña al color). */
function groupSummary(group: GroupEntry): string {
  return [
    `${group.count} ${group.count === 1 ? 'agent' : 'agents'}`,
    ...(group.attention > 0 ? [`■ ${group.attention}`] : []),
    ...(group.working > 0 ? [`● ${group.working}`] : []),
  ].join(' · ')
}

function groupRow(ctx: Ctx, group: GroupEntry, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, fx } = ctx
  const summary = groupSummary(group)
  const tag = group.isCurrent ? ' · current' : ''
  const left = padEnd(`${group.isCollapsed ? '▶' : '▼'} ${group.label}${tag}`, Math.max(8, width - summary.length - 1))
  return (
    <Button key={group.key} plain onPress={later(() => fx.ui.toggleGroup(group.workspaceId, group.key))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={group.isCurrent ? p.accent : p.text} bold>{left}</Text>
        <Text color={group.attention > 0 ? p.modified : p.muted}>{` ${summary}`}</Text>
      </Text>
    </Button>
  )
}

function agentRow(ctx: Ctx, r: AgentRow, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, act } = ctx
  const c = columns(width)
  const id = identityOf(r.view, placesOf(ctx))
  const tag = r.view.isHost ? ' ◂you' : ''
  const nameWidth = c.name - tag.length
  const color = stateColor(p, r.state)
  const label = c.isWide ? STATE_LABEL[r.state] : STATE_SHORT[r.state]
  return (
    <Button key={`agent:${r.key}`} plain onPress={later(() => act.select('agents', r.key))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸' : ' '}</Text>
        <Text color={color}>{`${stateGlyph(r.state)} `}</Text>
        <Text color={p.text}>{padEnd(id.harness, c.harness)}</Text>
        <Text color={p.muted}>{` ${padEnd(id.tab ?? '', c.tab)} `}</Text>
        <Text color={id.isGeneric ? p.muted : p.text} bold={isSelected && !id.isGeneric}>{padEnd(clip(id.name, nameWidth), nameWidth)}</Text>
        <Text color={p.muted}>{tag}</Text>
        <Text color={color}>{` ${padEnd(label, c.state)}`}</Text>
      </Text>
    </Button>
  )
}

function row(ctx: Ctx, entry: TreeEntry, isSelected: boolean, width: number): Tree {
  return isAgent(entry) ? agentRow(ctx, entry.row, isSelected, width) : groupRow(ctx, entry, isSelected, width)
}

function toolbar(ctx: Ctx, all: readonly AgentRow[]): Tree {
  const { Box, Text, Button, Input } = ctx.ui
  const { p, pui, fx, cols } = ctx
  if (pui.isSearching) {
    return (
      <Box flexDirection="row" columnGap={1}>
        <Input key="search" label="⌕" placeholder="agent, harness, workspace or state" value={pui.query} submitLabel="ok" autoFocus onInput={value => void fx.ui.setQuery(value)} onSubmit={() => undefined} />
        <Button key="search-close" dimColor onPress={later(fx.ui.toggleSearch)}>✕</Button>
      </Box>
    )
  }
  const counts = filterCounts(all)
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
    </Box>
  )
}

function strip(ctx: Ctx, entry: TreeEntry): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  if (!isAgent(entry)) {
    return (
      <Text wrap="truncate-end">
        <Text color={p.text} bold>{`${entry.isCollapsed ? '▶' : '▼'} ${entry.label}`}</Text>
        <Text color={p.muted}>{` · ${groupSummary(entry)}${entry.isCurrent ? ' · current workspace' : ''}`}</Text>
      </Text>
    )
  }
  const r = entry.row
  const id = identityOf(r.view, placesOf(ctx))
  return (
    <Text wrap="truncate-end">
      <Text color={stateColor(p, r.state)}>{`${stateGlyph(r.state)} `}</Text>
      <Text color={p.text} bold>{id.name}</Text>
      <Text color={p.accent}>{r.view.isOrchestrator ? ' ★' : ''}</Text>
      <Text color={p.muted}>{` · ${id.harness}${id.tab ? ` · ${id.tab}` : ''} · ${id.workspace} · ${STATE_LABEL[r.state]}${r.view.isHost ? ' · this session' : ''}`}</Text>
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

function groupActions(ctx: Ctx, group: GroupEntry): ActionSet {
  const { fx } = ctx
  return {
    primary: { key: 'group-toggle', label: group.isCollapsed ? '▼ Expand' : '▶ Collapse', hotkey: 'c', tone: 'primary', run: () => fx.ui.toggleGroup(group.workspaceId, group.key) },
    quick: [],
    menu: [],
  }
}

function actions(ctx: Ctx, entry: TreeEntry, links: Links): ActionSet {
  if (!isAgent(entry)) return groupActions(ctx, entry)
  const r = entry.row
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

function detail(ctx: Ctx, entry: TreeEntry, width: number): Tree[] {
  if (!isAgent(entry)) return []
  const r = entry.row
  const grouped = groupFields(r.view)
  return [...groupSections(ctx, 'agents', grouped.groups, width), metadataUnavailable(ctx, 'agents', grouped.unavailable, width)]
}

function viewer(ctx: Ctx, entry: TreeEntry): { title: string; body: Tree } {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  if (!isAgent(entry)) return { title: entry.label, body: <Box flexDirection="column" /> }
  const r = entry.row
  const id = identityOf(r.view, placesOf(ctx))
  const grouped = groupFields(r.view)
  const lines = (name: string, value: string, provenance: string | null) => (
    <Text wrap="wrap">
      <Text color={p.muted}>{`  ${padEnd(name, 11)}`}</Text>
      <Text color={p.text}>{value}</Text>
      {provenance ? <Text color={p.muted} dimColor>{`  ${provenance}`}</Text> : null}
    </Text>
  )
  return {
    title: `${stateGlyph(r.state)} ${id.name} · ${id.harness} · ${STATE_LABEL[r.state]}`,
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
  const entries = agentEntries(snap, pui)
  return listDetail<TreeEntry>(ctx, {
    tab: 'agents',
    items: entries,
    total: entries.length,
    keyOf: entry => entry.key,
    head,
    toolbar: toolbar(ctx, all),
    row,
    strip,
    actions: (c, entry) => actions(c, entry, links),
    detail,
    viewer,
    isPreferred: isAgent,
    hasDetail: isAgent,
    empty: `No agents match the filters (${clip(pui.query, 20) || FILTER_LABEL[pui.filter]}). Clear them to see all ${all.length}.`,
  })
}
