// Pestaña Results: agentes de las ejecuciones con su estado funcional, respuesta y acciones de revisión.
// La acción primaria depende del estado; el resumen aceptado largo se lee en el visor ampliado (⤢).
import type { ResultItem } from '../../../types'
import { resultKey } from '../../domain/results'
import { clip, padEnd } from '../../util'
import type { ActionItem, ActionSet } from '../action-bar'
import { listDetail } from '../list-detail'
import { banner, later, plainLine, type Ctx, type Tree } from '../sections'

function statusColor(ctx: Ctx, status: string): string {
  const { p } = ctx
  if (status === 'Completed') return p.added
  if (status === 'Reviewing') return p.accent
  if (status === 'Blocked') return p.modified
  if (status === 'Failed') return p.deleted
  if (status === 'Working' || status === 'Planning') return p.incoming
  if (status === 'Unknown') return p.modified
  return p.muted
}

function head(_ctx: Ctx, width: number): string {
  return `   ${padEnd('AGENT', Math.max(8, Math.min(22, width - 30)))} ${padEnd('STATUS', 10)} HARNESS`
}

function row(ctx: Ctx, item: ResultItem, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, act } = ctx
  return (
    <Button key={`res:${resultKey(item)}`} plain onPress={later(() => act.select('results', resultKey(item)))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸' : ' '}</Text>
        <Text color={statusColor(ctx, item.status)}>{'● '}</Text>
        <Text color={p.text} bold={isSelected}>{padEnd(item.agent, Math.max(8, Math.min(22, width - 30)))}</Text>
        <Text color={statusColor(ctx, item.status)}>{` ${padEnd(item.status, 10)}`}</Text>
        <Text color={p.muted}>{item.isOperable ? ` ${item.harness}` : ' skill · read-only'}</Text>
      </Text>
    </Button>
  )
}

function strip(ctx: Ctx, item: ResultItem): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  return (
    <Text wrap="truncate-end">
      <Text color={p.text} bold>{item.agent}</Text>
      <Text color={p.muted}>{` · ${item.harness} · ${item.mode} · `}</Text>
      <Text color={statusColor(ctx, item.status)}>{item.status}</Text>
      <Text color={p.muted}>{item.summary ? ` · ${clip(item.summary.replace(/\s+/g, ' '), 50)}` : ''}</Text>
    </Text>
  )
}

function flags(item: ResultItem) {
  return {
    isReviewable: item.hasTurn && (item.status === 'Reviewing' || item.status === 'Unknown'),
    canFollowUp: item.hasTurn && (item.status === 'Reviewing' || item.status === 'Completed'),
    needsCheck: item.checkpoints.length > 0 && !item.isVerified && !item.hasTurn,
  }
}

function actions(ctx: Ctx, item: ResultItem): ActionSet {
  const { act, fx } = ctx
  const key = resultKey(item)
  const { isReviewable, canFollowUp, needsCheck } = flags(item)
  const accept: ActionItem = { key: 'res-accept', label: '✔ Accept…', hotkey: 'a', tone: 'ok', run: () => act.startDraft('evidence', key) }
  const verify: ActionItem = { key: 'res-verify', label: '✔ Native check done', hotkey: 'k', run: () => act.startDraft('verify', key) }
  const advance: ActionItem = { key: 'res-advance', label: '▶ Advance run', hotkey: 'v', run: () => fx.results.advance(key) }
  const answer: ActionItem = { key: 'res-read', label: '≡ Answer', hotkey: 'l', run: () => fx.results.readOutput(key) }
  const follow: ActionItem = { key: 'res-follow', label: '↺ Follow-up…', hotkey: 'u', run: () => act.startDraft('followup', key) }
  const pause: ActionItem = { key: 'res-pause', label: item.isPaused ? '▶ Resume' : '❚❚ Pause', hotkey: 'p', run: () => fx.results.togglePause(key) }
  const primary =
    item.isOperable && isReviewable ? accept
    : item.isOperable && needsCheck ? verify
    : item.isOperable ? advance
    : item.paneId ? answer
    : null
  const quick = [
    ...(item.paneId && primary !== answer ? [answer] : []),
    ...(item.isOperable && primary !== advance ? [advance] : []),
    ...(item.isOperable && canFollowUp ? [follow] : []),
  ]
  const menu = [
    ...(item.isOperable ? [pause] : []),
    ...(item.isOperable && needsCheck && primary !== verify ? [verify] : []),
    ...(item.isOperable && isReviewable && primary !== accept ? [accept] : []),
  ]
  return { primary: primary ? { ...primary, tone: 'primary' } : null, quick, menu }
}

function detail(ctx: Ctx, item: ResultItem, _width: number): Tree[] {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  const { needsCheck } = flags(item)
  return [
    plainLine(ctx, 'Run', `${item.run}${item.isPaused ? ' (paused)' : ''} · ${item.stage}`, 6),
    item.note ? plainLine(ctx, 'Note', item.note, 6) : null,
    item.warning ? plainLine(ctx, 'Warning', item.warning, 6) : null,
    !item.isOperable ? banner(ctx, 'info', 'Run created by the herdr-orchestrator skill: operate it from its pane.') : null,
    needsCheck
      ? (
          <Box flexDirection="column">
            <Text color={p.muted}>NATIVE CHECK PENDING</Text>
            {item.checkpoints.map(check => <Text color={p.modified} wrap="truncate-end">{`• ${check}`}</Text>)}
          </Box>
        )
      : null,
    item.summary
      ? (
          <Box flexDirection="column">
            <Text color={p.muted}>ACCEPTED</Text>
            <Text color={p.text} wrap="truncate-end">{clip(item.summary.replace(/\s+/g, ' '), 400)}</Text>
          </Box>
        )
      : null,
    item.status === 'Reviewing' ? banner(ctx, 'info', 'Ready is not completed: read the answer and accept it with a new fragment as evidence.') : null,
    item.status === 'Unknown' && item.hasTurn ? banner(ctx, 'warning', 'Delivery not confirmed. It is never resent automatically: inspect the pane.') : null,
  ]
}

function viewer(ctx: Ctx, item: ResultItem): { title: string; body: Tree } {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  return {
    title: `${item.agent} · ${item.status}`,
    body: (
      <Box flexDirection="column">
        {plainLine(ctx, 'Run', `${item.run} · ${item.stage}`, 6)}
        {item.summary ? <Text color={p.text} wrap="wrap">{item.summary}</Text> : <Text color={p.muted}>No accepted summary yet.</Text>}
        {item.evidence ? <Text color={p.muted} wrap="wrap">{`Evidence: “${item.evidence}”`}</Text> : null}
        {item.checkpoints.map(check => <Text color={p.modified} wrap="wrap">{`• ${check}`}</Text>)}
      </Box>
    ),
  }
}

export function resultsView(ctx: Ctx): Tree {
  const { Text } = ctx.ui
  const { p, vm } = ctx
  const items = vm.snap?.results ?? []
  return listDetail<ResultItem>(ctx, {
    tab: 'results',
    items,
    total: items.length,
    keyOf: resultKey,
    head,
    toolbar: <Text color={p.muted} wrap="truncate-end">Ready is not completed · accept a result with evidence</Text>,
    row,
    strip,
    actions,
    detail,
    viewer,
    empty: 'No runs yet. Deploy agents from + New; skill runs appear here read-only.',
  })
}
