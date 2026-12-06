// Marco del panel: cabecera de una fila, pestañas siempre accesibles, pie, confirmación/borrador/progreso y visor.
// Sin marco propio (lo pone el motor) y sin separaciones decorativas: cada fila aporta información o una acción.
import type { Tab } from '../../types'
import { clip, formatAge } from '../util'
import { fitSegments, type Segment } from './band'
import { DOCK_EXTRA } from './layout'
import { later, type Ctx, type Tree } from './sections'
import { toneColor } from './palette'

// --- Cabecera --------------------------------------------------------------------------------

export function header(ctx: Ctx): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, cols, tier, act } = ctx
  const counters = vm.snap?.counters
  const isOffline = Boolean(vm.snap?.error)
  const badge = vm.busy
    ? { text: '◌ WORKING', color: p.incoming }
    : isOffline
      ? { text: '⚠ OFFLINE', color: p.modified }
      : { text: '● LIVE', color: p.added }
  const isTight = tier === 'compact'
  const title = isTight ? '◆ ACC  ' : cols >= 100 ? `◆ Agent Control Center v${ctx.version}  ` : `◆ ACC${cols >= 60 ? ` v${ctx.version}` : ''}  `
  const orchestrator = vm.snap?.orchestrator
  const segments: Segment[] = counters
    ? [
        { text: title, color: p.accent, bold: true, priority: 0 },
        { text: isTight ? `${counters.total}  ` : `${counters.total} agents  `, color: p.text, priority: 1 },
        ...(counters.active ? [{ text: isTight ? `● ${counters.active}  ` : `● ${counters.active} working  `, color: p.added, priority: 2 }] : []),
        ...(counters.pending ? [{ text: isTight ? `■ ${counters.pending}  ` : `■ ${counters.pending} blocked  `, color: p.modified, priority: 3 }] : []),
        ...(counters.done ? [{ text: isTight ? `◆ ${counters.done}  ` : `◆ ${counters.done} done  `, color: p.incoming, priority: 4 }] : []),
        ...(orchestrator ? [{ text: `★ ${clip(orchestrator.name, 18)}`, color: p.accent, priority: 5 }] : []),
      ]
    : [{ text: `${title}Reading Herdr…`, color: p.muted, priority: 0 }]
  const visible = fitSegments(segments, Math.max(10, cols - badge.text.length - 1))
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Text wrap="truncate-end">
        {visible.map(segment => <Text color={segment.color} bold={segment.bold}>{segment.text}</Text>)}
      </Text>
      <Box flexDirection="row" gap={1}>
        <Text color={badge.color}>{badge.text}</Text>
        <Button key="close" dimColor onPress={later(act.closePane)}>✕ Close</Button>
      </Box>
    </Box>
  )
}

// --- Pestañas --------------------------------------------------------------------------------

const TABS: readonly { tab: Tab; full: string; short: string; tiny: string; hotkey: string }[] = [
  { tab: 'agents', full: 'Agents', short: 'Agents', tiny: 'Ag', hotkey: '1' },
  { tab: 'inbox', full: 'Inbox', short: 'Inbox', tiny: 'In', hotkey: '2' },
  { tab: 'plans', full: 'Plans', short: 'Plans', tiny: 'Pl', hotkey: '3' },
  { tab: 'results', full: 'Results', short: 'Res', tiny: 'Rs', hotkey: '4' },
  { tab: 'activity', full: 'Activity', short: 'Act', tiny: 'Ac', hotkey: '5' },
  { tab: 'delegate', full: '+ New', short: '+', tiny: '+', hotkey: '6' },
]

/** Contador de una pestaña; null cuando no aporta nada (solo se muestra lo relevante). */
function tabCount(ctx: Ctx, tab: Tab): number | null {
  const snap = ctx.vm.snap
  if (!snap) return null
  const count = tab === 'agents' ? snap.counters.total : tab === 'inbox' ? snap.counters.inbox : tab === 'plans' ? snap.counters.plans : tab === 'results' ? snap.results.length : 0
  return tab === 'agents' || count > 0 ? count : null
}

export function tabsRow(ctx: Ctx): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act, fx, cols } = ctx
  const level = cols >= 64 ? 'full' : cols >= 44 ? 'short' : 'tiny'
  return (
    <Box flexDirection="row" columnGap={1}>
      {TABS.map(entry => {
        const count = tabCount(ctx, entry.tab)
        const isActive = vm.tab === entry.tab
        const caption = `${entry[level]}${count === null ? '' : ` ${count}`}`
        const alert = entry.tab === 'inbox' && (count ?? 0) > 0 ? p.modified : entry.tab === 'plans' && (count ?? 0) > 0 ? p.accent : p.text
        return (
          <Button key={`tab:${entry.tab}`} hotkey={entry.hotkey} variant={isActive ? 'primary' : 'secondary'} onPress={later(async () => { await fx.ui.zoom(null); await act.showTab(entry.tab) })}>
            {isActive
              ? <Text backgroundColor={p.accent} color="#0B0E14" bold>{` ${caption} `}</Text>
              : <Text color={alert}>{caption}</Text>}
          </Button>
        )
      })}
    </Box>
  )
}

// --- Confirmación, borrador y progreso (comparten el dock inferior) -----------------------------

/** Filas que ocupan estos bloques por encima del dock normal (la lista cede esas filas). */
export function dockExtraRows(ctx: Ctx): number {
  const { vm } = ctx
  if (vm.busy) return 0
  if (vm.confirm) return DOCK_EXTRA.confirm
  if (vm.draft) return DOCK_EXTRA.draft
  return 0
}

/** Confirmación en línea (✔ y / ✕ n): ninguna acción con efectos corre sin ella. */
function confirmRow(ctx: Ctx): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const pending = vm.confirm
  if (!pending) return null
  return (
    <Box flexDirection="column">
      <Text color={p.accent} wrap="wrap">{`? ${pending.summary}`}</Text>
      {pending.warning ? <Text color={p.modified} wrap="wrap">{`⚠ ${pending.warning}`}</Text> : null}
      <Box flexDirection="row" gap={1}>
        <Button key="confirm" hotkey="y" variant="primary" autoFocus onPress={later(act.confirmAction)}>✔ Confirm</Button>
        <Button key="cancel" hotkey="n" onPress={later(act.cancelConfirm)}>✕ Cancel</Button>
      </Box>
    </Box>
  )
}

const DRAFT_LABELS = {
  message: { label: 'Message', submit: 'Send', placeholder: 'Text for the agent (delivery is verified)' },
  ask: { label: 'Ask orchestrator', submit: 'Ask', placeholder: 'What should the orchestrator analyse?' },
  comment: { label: 'Comment', submit: 'Save', placeholder: 'Comment for this plan version' },
  evidence: { label: 'Evidence (1/2)', submit: 'Next', placeholder: 'Quote a new fragment of the answer (12+ characters)' },
  summary: { label: 'Summary (2/2)', submit: 'Accept', placeholder: 'Reviewed result, passed as context to dependent agents' },
  verify: { label: 'Native check', submit: 'Confirm', placeholder: 'What you checked in the pane (e.g. /status shows read-only)' },
  followup: { label: 'Follow-up', submit: 'Queue', placeholder: 'Correction or review within the same task' },
  field: { label: 'Value', submit: 'Set', placeholder: '' },
} as const

/** Entrada de texto libre del panel. */
function draftRow(ctx: Ctx): Tree {
  const { Box, Input, Button } = ctx.ui
  const { vm, act } = ctx
  const draft = vm.draft
  if (!draft) return null
  const meta = draft.purpose === 'field' ? { ...DRAFT_LABELS.field, label: draft.carry ?? 'Value' } : DRAFT_LABELS[draft.purpose]
  return (
    <Box flexDirection="column">
      <Input key={`draft:${draft.purpose}:${draft.target}`} label={meta.label} value={draft.text} placeholder={meta.placeholder} submitLabel={meta.submit} rows={2} autoFocus onSubmit={value => void act.submitDraft(value)} />
      <Button key="draft-cancel" onPress={later(act.cancelDraft)}>Cancel</Button>
    </Box>
  )
}

/** Progreso, confirmación o borrador; null si no hay ninguno (entonces el dock muestra el elemento seleccionado). */
export function bottomArea(ctx: Ctx): Tree {
  const { Progress } = ctx.ui
  const { p, vm } = ctx
  if (vm.busy) return <Progress label={vm.busy.label} color={p.accent} />
  return confirmRow(ctx) ?? draftRow(ctx)
}

// --- Pie ---------------------------------------------------------------------------------------

/** Aviso (un clic lo descarta): tono y glifo. */
export function noticeButton(ctx: Ctx): Tree {
  const { Text, Button } = ctx.ui
  const { p, vm, fx } = ctx
  if (!vm.notice) return null
  const glyph = vm.notice.tone === 'success' ? '✔' : vm.notice.tone === 'error' ? '✖' : vm.notice.tone === 'warning' ? '⚠' : 'i'
  return (
    <Button key="notice" plain onPress={later(fx.ui.dismissNotice)}>
      <Text color={toneColor(p, vm.notice.tone)} wrap="truncate-end">{`${glyph} ${vm.notice.text}  ✕`}</Text>
    </Button>
  )
}

/** Pie de una fila: conexión (o aviso) a la izquierda; Refresh, información y modo banda a la derecha. */
export function footer(ctx: Ctx): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act, fx } = ctx
  const isHealthy = !vm.snap?.error
  const age = vm.snap ? formatAge(vm.snap.at, vm.now) : '—'
  const notice = noticeButton(ctx)
  return (
    <Box flexDirection="row" justifyContent="space-between">
      {notice ?? (
        <Text wrap="truncate-end">
          <Text color={isHealthy ? p.added : p.modified}>● </Text>
          <Text color={p.muted}>{isHealthy ? `Herdr · ${age} ago` : clip(vm.snap?.error ?? 'Herdr unreachable', 48)}</Text>
        </Text>
      )}
      <Box flexDirection="row" gap={1}>
        <Button key="refresh" hotkey="r" dimColor onPress={later(act.refresh)}>↻ Refresh</Button>
        <Button key="info" hotkey="h" dimColor onPress={later(fx.ui.toggleInfo)}>ⓘ</Button>
        <Button key="compact" hotkey="g" dimColor onPress={later(act.closePane)}>⤡ Compact</Button>
      </Box>
    </Box>
  )
}

// --- Visores a pantalla completa (logs, planes, resultados, información) ------------------------

/** Marco de un visor: título, botón de volver y un único área con desplazamiento (`overflowY`, uno por árbol). */
export function viewerFrame(ctx: Ctx, title: string, onBack: () => Promise<unknown>, body: Tree, backKey = 'viewer-close'): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p } = ctx
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={p.accent} bold wrap="truncate-end">{title}</Text>
        <Button key={backKey} hotkey="b" onPress={later(onBack)}>← Back</Button>
      </Box>
      <Box flexDirection="column" overflowY="scroll">{body}</Box>
    </Box>
  )
}

/** Salida de texto (logs, respuesta, plan exportado): hasta 500 líneas, con botón para cerrarla. */
export function outputView(ctx: Ctx): Tree {
  const { Text } = ctx.ui
  const { p, vm, act } = ctx
  if (!vm.output) return null
  const lines = vm.output.text.split('\n').slice(-500)
  return viewerFrame(ctx, vm.output.title, act.dismissOutput, lines.map(line => <Text color={p.text} wrap="truncate-end">{line || ' '}</Text>), 'output-close')
}

/** Información contextual: leyenda de procedencia, atajos y notas de seguridad (antes ocupaban filas fijas). */
export function infoView(ctx: Ctx): Tree {
  const { Box, Text } = ctx.ui
  const { p, fx } = ctx
  const line = (name: string, text: string) => (
    <Text wrap="wrap">
      <Text color={p.accent}>{name.padEnd(14)}</Text>
      <Text color={p.text}>{text}</Text>
    </Text>
  )
  return viewerFrame(
    ctx,
    'ⓘ Info',
    fx.ui.toggleInfo,
    <Box flexDirection="column">
      <Text color={p.muted}>PROVENANCE</Text>
      {line('reg', 'registered by this mod or by the herdr-orchestrator skill')}
      {line('det', 'detected by Herdr')}
      {line('inf', 'inferred from the agent transcript (never invented)')}
      {line('?', 'unknown: listed under “Metadata unavailable”')}
      <Text color={p.muted}>KEYS</Text>
      {line('1-6', 'tabs · r refresh · g compact band · b back')}
      {line('/ s t w z', 'search · sort · details · actions menu · expand viewer')}
      {line('[ ]', 'previous / next page of the list · ↑ ↓ PgUp PgDn move the selection')}
      {line('y / n', 'confirm / cancel a pending action')}
      <Text color={p.muted}>SAFETY</Text>
      {line('', 'Nothing runs without confirmation. Reviewing a plan only records your decision: nothing is sent to the agent and its mode or permissions do not change.')}
      {line('', 'Answers that widen permissions never get a button. The current session answers in its own dialog.')}
      {line('', 'Ready is not completed: accept a result with a new fragment of the answer as evidence.')}
    </Box>,
  )
}
