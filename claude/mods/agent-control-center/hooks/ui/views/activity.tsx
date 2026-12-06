// Pestaña Activity: línea de tiempo de alta densidad (auditoría `acc/v1`), más reciente primero, con filtros por tipo.
import type { ActivityKind, Envelope } from '../../../types'
import { ACTIVITY_KIND_LABEL, ACTIVITY_KINDS, activityKey, activityRows, activitySummary } from '../../domain/activity-list'
import { clip, formatAge, padEnd } from '../../util'
import type { ActionSet } from '../action-bar'
import { listDetail } from '../list-detail'
import { later, plainLine, type Ctx, type Tree } from '../sections'

function kindColor(ctx: Ctx, entry: Envelope): string {
  const { p } = ctx
  return entry.kind === 'decision' ? p.accent : entry.kind === 'message' ? p.incoming : entry.kind === 'plan' ? p.outgoing : p.muted
}

function head(_ctx: Ctx, width: number): string {
  return `  ${padEnd('AGE', 4)} ${padEnd('AGENT', 16)} ${padEnd('EVENT', Math.max(12, Math.min(24, width - 40)))} DETAIL`
}

function row(ctx: Ctx, entry: Envelope, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, act, vm } = ctx
  const eventWidth = Math.max(12, Math.min(24, width - 40))
  return (
    <Button key={`act:${activityKey(entry)}`} plain onPress={later(() => act.select('activity', activityKey(entry)))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸ ' : '  '}</Text>
        <Text color={p.muted}>{padEnd(formatAge(entry.ts, vm.now), 4)}</Text>
        <Text color={p.text} bold={isSelected}>{` ${padEnd(entry.agent ?? '—', 16)}`}</Text>
        <Text color={kindColor(ctx, entry)}>{` ${padEnd(entry.event, eventWidth)}`}</Text>
        <Text color={p.muted}>{` ${clip(activitySummary(entry), Math.max(8, width - 28 - eventWidth))}`}</Text>
      </Text>
    </Button>
  )
}

function toolbar(ctx: Ctx): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, pui, fx } = ctx
  return (
    <Box flexDirection="row" columnGap={1}>
      {ACTIVITY_KINDS.map((kind: ActivityKind) => (
        <Button key={`akind:${kind}`} plain onPress={later(() => fx.ui.setActivityKind(kind))}>
          {pui.activityKind === kind
            ? <Text backgroundColor={p.accent} color="#0B0E14" bold>{` ${ACTIVITY_KIND_LABEL[kind]} `}</Text>
            : <Text color={p.text}>{ACTIVITY_KIND_LABEL[kind]}</Text>}
        </Button>
      ))}
    </Box>
  )
}

function strip(ctx: Ctx, entry: Envelope): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  return (
    <Text wrap="truncate-end">
      <Text color={p.text} bold>{entry.agent ?? '—'}</Text>
      <Text color={kindColor(ctx, entry)}>{` · ${entry.event}`}</Text>
      <Text color={p.muted}>{` · ${activitySummary(entry)}`}</Text>
    </Text>
  )
}

const noActions = (): ActionSet => ({ primary: null, quick: [], menu: [] })

function detail(ctx: Ctx, entry: Envelope, width: number): Tree[] {
  return [
    plainLine(ctx, 'When', new Date(entry.ts).toISOString(), 9),
    plainLine(ctx, 'Kind', entry.kind, 9),
    plainLine(ctx, 'Pane', entry.pane_id ?? '—', 9),
    plainLine(ctx, 'Data', clip(JSON.stringify(entry.data ?? null), Math.max(20, width - 12)), 9),
  ]
}

function viewer(ctx: Ctx, entry: Envelope): { title: string; body: Tree } {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  return {
    title: `${entry.agent ?? '—'} · ${entry.event}`,
    body: (
      <Box flexDirection="column">
        {plainLine(ctx, 'When', new Date(entry.ts).toISOString(), 9)}
        {plainLine(ctx, 'Kind', `${entry.kind} (${entry.schema})`, 9)}
        {plainLine(ctx, 'Pane', entry.pane_id ?? '—', 9)}
        {plainLine(ctx, 'Workspace', entry.workspace_id ?? '—', 9)}
        {JSON.stringify(entry.data ?? null, null, 2).split('\n').map(line => <Text color={p.text} wrap="wrap">{line || ' '}</Text>)}
      </Box>
    ),
  }
}

export function activityView(ctx: Ctx): Tree {
  const { vm, pui } = ctx
  const all = vm.snap?.activity ?? []
  const entries = activityRows(all, pui.activityKind)
  return listDetail<Envelope>(ctx, {
    tab: 'activity',
    items: entries,
    total: all.length,
    keyOf: activityKey,
    head,
    toolbar: toolbar(ctx),
    row,
    strip,
    actions: noActions,
    detail,
    viewer,
    empty: 'No activity yet. State changes, answers, messages and reviews are recorded here.',
  })
}
