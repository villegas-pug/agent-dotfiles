// Vista única NEXUS: cabecera, filtros, árbol de agentes por workspace y dock contextual del agente seleccionado.
// Los nombres salen de datos verificables de Herdr (alias, título de la terminal, carpeta, etiquetas de workspace y tab);
// los ids técnicos solo aparecen en el visor. El dock solo crece bajo demanda: solicitud, opciones, confirmación o borrador.
import type { InboxRequest, Places } from '../../types'
import { isAttention, STATE_LABEL, type AgentRow } from '../domain/agent-list'
import { agentEntries, identityOf, type AgentEntry, type GroupEntry, type TreeEntry } from '../domain/agent-tree'
import { clip, padEnd } from '../util'
import { chips, confirmBlock, confirmRows, draftBlock, DRAFT_ROWS, header, noticeButton } from './chrome'
import { columnsFor, listRows, MIN_ROWS_FOR_COLUMN_HEAD, STATE_WIDTH, type Cols } from './layout'
import { pickSelected } from './model'
import { harnessColor, PALETTE as p, stateColor, stateGlyph } from './palette'
import { later, type Ctx, type Tree } from './sections'
import { windowOf } from './window'

const NO_PLACES: Places = { workspaces: {}, tabs: {} }
const isAgent = (entry: TreeEntry): entry is AgentEntry => entry.kind === 'agent'

export const KIND_TAG = { plan: '◆ PLAN', permission: '▲ PERMISSION', question: '? QUESTION', blocked: '■ BLOCKED' } as const

/** ¿Se puede responder desde el panel? No en la sesión anfitriona ni con un diálogo sin reconocer. */
export function isAnswerable(ctx: Ctx, request: InboxRequest): boolean {
  return ctx.vm.snap?.hostPane !== request.paneId && request.kind !== 'unrecognized'
}

// --- Árbol ---------------------------------------------------------------------------------------

function groupRow(ctx: Ctx, group: GroupEntry): Tree {
  const { Text, Button } = ctx.ui
  const { nav, cols } = ctx
  const right = `${group.attention > 0 ? `◆ ${group.attention} · ` : ''}${group.count}`
  const left = padEnd(`${group.isCollapsed ? '▸' : '▾'} ${group.label}${group.isCurrent ? ' · current' : ''}`, Math.max(8, cols - right.length - 1))
  return (
    <Button key={group.key} plain onPress={later(() => nav.toggleGroup(group.workspaceId))}>
      <Text wrap="truncate-end" backgroundColor={p.surface}>
        <Text color={group.isCurrent ? p.accent : p.text} bold>{left}</Text>
        <Text color={group.attention > 0 ? p.attention : p.muted}>{` ${right}`}</Text>
      </Text>
    </Button>
  )
}

function agentRow(ctx: Ctx, entry: AgentEntry, isSelected: boolean, branch: string, c: Cols): Tree {
  const { Text, Button } = ctx.ui
  const { act, vm } = ctx
  const r = entry.row
  const id = identityOf(r.view, vm.snap?.places ?? NO_PLACES)
  const tag = r.view.isHost ? ' ◂ you' : ''
  const nameWidth = Math.max(4, c.name - tag.length)
  const color = stateColor(r.state)
  return (
    <Button key={`agent:${r.key}`} plain onPress={later(() => act.select(r.key))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.selection : undefined}>
        <Text color={p.accent}>{isSelected ? '▎' : ' '}</Text>
        <Text color={p.muted}>{`${branch} `}</Text>
        <Text color={harnessColor(r.view.harness)}>{padEnd(id.harness, c.harness)}</Text>
        {c.hasTab ? <Text color={p.muted}>{` ${padEnd(id.tab ?? '', c.tab)}`}</Text> : null}
        <Text color={id.isGeneric ? p.muted : p.text} bold={isSelected && !id.isGeneric}>{` ${padEnd(clip(id.name, nameWidth), nameWidth)}`}</Text>
        <Text color={p.accent}>{tag}</Text>
        <Text color={color}>{` ${stateGlyph(r.state)} ${padEnd(STATE_LABEL[r.state], STATE_WIDTH)}`}</Text>
      </Text>
    </Button>
  )
}

function columnHead(ctx: Ctx, c: Cols): Tree {
  const { Text } = ctx.ui
  const text = `   ${padEnd('HARNESS', c.harness)}${c.hasTab ? ` ${padEnd('TAB', c.tab)}` : ''} ${padEnd('AGENT / TASK', c.name)} ${padEnd('STATUS', STATE_WIDTH + 2)}`
  return <Text color={p.muted} wrap="truncate-end">{text}</Text>
}

function emptyState(ctx: Ctx): Tree {
  const { Text } = ctx.ui
  const { vm } = ctx
  const snap = vm.snap
  const text = !snap
    ? '◈ Reading Herdr…'
    : snap.error
      ? '⚠ Herdr is not reachable from this session.'
      : snap.agents.length === 0
        ? '◈ No agents in Herdr yet. Start one in a pane and it shows up here.'
        : vm.paneUi.filter === 'attention'
          ? '✓ Nothing needs your attention.'
          : '◈ No agents in this workspace.'
  return <Text color={snap?.error ? p.error : p.muted} wrap="wrap">{text}</Text>
}

// --- Dock ----------------------------------------------------------------------------------------

/** Un bloque del dock con las filas que ocupa (la lista cede exactamente ese espacio). */
type Part = { node: Tree; rows: number }

/** Primera fila del dock: error de Herdr, aviso o la ruta del agente seleccionado. */
function topLine(ctx: Ctx, row: AgentRow | null): Tree {
  const { Text } = ctx.ui
  const { vm } = ctx
  if (vm.snap?.error) return <Text color={p.error} wrap="truncate-end">{`⚠ ${clip(vm.snap.error, Math.max(10, ctx.cols - 3))}`}</Text>
  const notice = noticeButton(ctx)
  if (notice) return notice
  if (!row) return <Text color={p.muted}>⌖ —</Text>
  const id = identityOf(row.view, vm.snap?.places ?? NO_PLACES)
  return (
    <Text wrap="truncate-end">
      <Text color={p.accent}>{'⌖ '}</Text>
      <Text color={p.text}>{`${id.workspace} / `}</Text>
      <Text color={harnessColor(row.view.harness)}>{id.harness}</Text>
      <Text color={p.muted}>{`${id.tab ? ` / ${id.tab}` : ''} · `}</Text>
      <Text color={p.text} bold>{id.name}</Text>
    </Text>
  )
}

/** Solicitud del agente en una fila: qué pide, o por qué no se puede responder desde aquí. */
function requestLine(ctx: Ctx, row: AgentRow): Tree {
  const { Text } = ctx.ui
  const { cols } = ctx
  const request = row.request
  const tag = KIND_TAG[row.state as keyof typeof KIND_TAG]
  const color = stateColor(row.state)
  let text: string
  if (!request) text = 'waiting for a decision — use Focus'
  else if (ctx.vm.snap?.hostPane === request.paneId) text = 'this is the current session — answer in its own dialog'
  else if (request.kind === 'unrecognized') text = 'dialog not recognized — answer it in the pane (Focus)'
  else if (request.kind === 'planApproval') text = planTitle(request)
  else text = request.question.replace(/\s+/g, ' ')
  return (
    <Text wrap="truncate-end">
      <Text color={color} bold>{tag}</Text>
      <Text color={p.text}>{` · ${clip(text, Math.max(10, cols - tag.length - 3))}`}</Text>
    </Text>
  )
}

/** Primera línea con texto del plan (sin marcas de encabezado); si no hay plan, la pregunta del diálogo. */
export function planTitle(request: InboxRequest): string {
  const first = request.plan?.split('\n').map(line => line.replace(/^[#>\-*\s]+/, '').trim()).find(Boolean)
  return (first ?? request.question).replace(/\s+/g, ' ')
}

/** Opciones del diálogo de un permiso o una pregunta: botón si se puede responder, texto atenuado si no. */
function optionsPart(ctx: Ctx, request: InboxRequest): Part {
  const { Box, Text, Button } = ctx.ui
  const { act } = ctx
  const isOk = isAnswerable(ctx, request)
  return {
    rows: request.options.length,
    node: (
      <Box flexDirection="column">
        {request.options.map(choice => {
          const text = `${choice.index}. ${choice.label}`
          if (!isOk || !choice.isAllowed) return <Text color={p.muted} dimColor wrap="truncate-end">{`  ${text}${choice.reason ? ` — ${choice.reason}` : ''}`}</Text>
          const color = choice.role === 'approveOnce' ? p.success : choice.role === 'reject' ? p.error : p.text
          return (
            <Button key={`opt:${request.id}:${choice.index}`} plain onPress={later(() => act.requestAnswer(request.id, choice.index))}>
              <Text color={color} wrap="truncate-end">{`  ${text}`}</Text>
            </Button>
          )
        })}
      </Box>
    ),
  }
}

/** Acciones contextuales: Review plan (solo en un plan), Focus, Message y Output. Ninguna responde por su cuenta. */
function actionsPart(ctx: Ctx, row: AgentRow): Part {
  const { Box, Text, Button } = ctx.ui
  const { act, nav, cols } = ctx
  const canReview = row.state === 'plan' && row.request !== null && isAnswerable(ctx, row.request)
  const primary = canReview ? 'review' : isAttention(row.state) ? 'focus' : row.state === 'working' || row.state === 'done' ? 'output' : 'message'
  const variant = (id: string) => (id === primary ? 'primary' : 'secondary')
  return {
    rows: cols >= 44 ? 1 : 2,
    node: (
      <Box flexDirection="row" columnGap={1} flexWrap="wrap">
        {canReview ? <Button key="act:review" hotkey="v" variant={variant('review')} onPress={later(nav.openReview)}><Text color={p.plan} bold>Review plan</Text></Button> : null}
        <Button key="act:focus" hotkey="f" variant={variant('focus')} onPress={later(() => act.focus(row.key))}><Text color={p.accent} bold={primary === 'focus'}>Focus</Text></Button>
        <Button key="act:message" hotkey="m" variant={variant('message')} onPress={later(() => act.startDraft(row.key))}><Text color={p.text} bold={primary === 'message'}>Message</Text></Button>
        <Button key="act:output" hotkey="o" variant={variant('output')} onPress={later(() => act.showOutput(row.key))}><Text color={p.text} bold={primary === 'output'}>Output</Text></Button>
      </Box>
    ),
  }
}

function dockParts(ctx: Ctx, row: AgentRow | null): Part[] {
  const { Progress } = ctx.ui
  const { vm } = ctx
  const parts: Part[] = [{ node: topLine(ctx, row), rows: 1 }]
  if (!row) return parts
  if (isAttention(row.state)) parts.push({ node: requestLine(ctx, row), rows: 1 })
  if (vm.busy) return [...parts, { node: <Progress label={vm.busy.label} color={p.accent} />, rows: 1 }]
  if (vm.confirm) return [...parts, { node: confirmBlock(ctx), rows: confirmRows(ctx) }]
  if (vm.draft) return [...parts, { node: draftBlock(ctx), rows: DRAFT_ROWS }]
  const request = row.request
  if (request && (request.kind === 'permission' || request.kind === 'question') && request.options.length > 0) parts.push(optionsPart(ctx, request))
  parts.push(actionsPart(ctx, row))
  return parts
}

/** Agente seleccionado: el guardado si sigue visible; si no, el primero con atención y, en último término, el primero. */
export function selectedEntry(ctx: Ctx, entries: readonly TreeEntry[]): AgentEntry | null {
  return pickSelected(entries.filter(isAgent), entry => entry.key, ctx.vm.selected, entry => isAttention(entry.row.state))
}

// --- Vista -----------------------------------------------------------------------------------------

export function nexusView(ctx: Ctx): Tree {
  const { Box, Button } = ctx.ui
  const { vm, nav, cols, rows, viewport } = ctx
  const pui = vm.paneUi
  const entries = vm.snap ? agentEntries(vm.snap, pui) : []
  const selected = selectedEntry(ctx, entries)
  const row = selected?.row ?? null

  const dock = dockParts(ctx, row)
  const count = listRows(rows, dock.reduce((sum, part) => sum + part.rows, 0))
  viewport.listRows = count
  const win = windowOf(entries.length, count, entries.findIndex(entry => entry.key === selected?.key), pui.offset)
  const c = columnsFor(cols)
  const hasHeaders = entries.some(entry => entry.kind === 'group')

  const scroll = (
    <Box flexDirection="row" columnGap={1}>
      {win.above > 0 ? <Button key="list-up" hotkey="[" dimColor onPress={later(() => nav.moveSelection(-nav.page()))}>{`▲${win.above}`}</Button> : null}
      {win.below > 0 ? <Button key="list-down" hotkey="]" dimColor onPress={later(() => nav.moveSelection(nav.page()))}>{`▼${win.below}`}</Button> : null}
    </Box>
  )

  return (
    <Box flexDirection="column">
      {header(ctx)}
      <Box flexDirection="row" justifyContent="space-between">
        {chips(ctx)}
        {scroll}
      </Box>
      {entries.length > 0 && rows >= MIN_ROWS_FOR_COLUMN_HEAD ? columnHead(ctx, c) : null}
      {entries.length === 0
        ? emptyState(ctx)
        : entries.slice(win.start, win.end).map((entry, i) => {
            if (!isAgent(entry)) return groupRow(ctx, entry)
            const next = entries[win.start + i + 1]
            const branch = !hasHeaders ? ' ' : !next || !isAgent(next) ? '└' : '├'
            return agentRow(ctx, entry, entry.key === selected?.key, branch, c)
          })}
      {dock.map(part => part.node)}
    </Box>
  )
}
