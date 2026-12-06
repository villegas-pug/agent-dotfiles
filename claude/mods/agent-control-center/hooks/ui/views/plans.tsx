// Pestaña Plans: planes por agente con versiones, diff de la anterior a la última, revisión y exportación.
// Revisar solo registra la decisión: nada se envía al agente. El visor ampliado (⤢) muestra el plan completo.
import type { PlanDoc, PlanStatus } from '../../../types'
import { lineDiff, STATUS_LABEL } from '../../domain/plans'
import { clip, formatAge, padEnd } from '../../util'
import type { ActionItem, ActionSet } from '../action-bar'
import { listDetail } from '../list-detail'
import { later, type Ctx, type Tree } from '../sections'

function statusColor(ctx: Ctx, status: PlanStatus): string {
  const { p } = ctx
  return status === 'approved' ? p.added : status === 'rejected' ? p.deleted : status === 'changes' ? p.modified : p.accent
}

function head(_ctx: Ctx, width: number): string {
  return `   ${padEnd('AGENT', Math.max(8, Math.min(22, width - 26)))} ${padEnd('VER', 4)} ${padEnd('STATUS', 10)} AGE`
}

function row(ctx: Ctx, doc: PlanDoc, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, act, vm } = ctx
  const latest = doc.versions[doc.versions.length - 1]
  return (
    <Button key={`plan:${doc.key}`} plain onPress={later(() => act.select('plans', doc.key))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸' : ' '}</Text>
        <Text color={statusColor(ctx, doc.status)}>{'◆ '}</Text>
        <Text color={p.text} bold={isSelected}>{padEnd(doc.agent, Math.max(8, Math.min(22, width - 26)))}</Text>
        <Text color={p.muted}>{` ${padEnd(`v${doc.versions.length}`, 4)} `}</Text>
        <Text color={statusColor(ctx, doc.status)}>{padEnd(STATUS_LABEL[doc.status], 10)}</Text>
        <Text color={p.muted}>{` ${latest ? formatAge(latest.ts, vm.now) : ''}`}</Text>
      </Text>
    </Button>
  )
}

function strip(ctx: Ctx, doc: PlanDoc): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  return (
    <Text wrap="truncate-end">
      <Text color={p.text} bold>{doc.agent}</Text>
      <Text color={p.muted}>{` · ${doc.harness}${doc.model ? ` · ${doc.model}` : ''} · `}</Text>
      <Text color={statusColor(ctx, doc.status)}>{STATUS_LABEL[doc.status]}</Text>
    </Text>
  )
}

function shownVersion(ctx: Ctx, doc: PlanDoc) {
  const view = ctx.vm.planView?.key === doc.key ? ctx.vm.planView : null
  const shown = Math.min(view?.version ?? doc.versions.length, doc.versions.length)
  return { view, shown }
}

function actions(ctx: Ctx, doc: PlanDoc): ActionSet {
  const { act, fx } = ctx
  const { view, shown } = shownVersion(ctx, doc)
  const quick: ActionItem[] = [
    { key: 'plan-approve', label: '✔ Approve', hotkey: 'a', tone: 'ok', run: () => fx.plans.review(doc.key, 'approved') },
    { key: 'plan-changes', label: '↺ Changes', hotkey: 'c', tone: 'warn', run: () => fx.plans.review(doc.key, 'changes') },
    { key: 'plan-reject', label: '✕ Reject', hotkey: 'x', tone: 'danger', run: () => fx.plans.review(doc.key, 'rejected') },
  ]
  const menu: ActionItem[] = [
    { key: 'plan-comment', label: '✎ Comment', hotkey: 'k', run: () => act.startDraft('comment', doc.key) },
    { key: 'plan-export', label: '⇩ Export .md', hotkey: 'e', run: () => fx.plans.exportLatest(doc.key) },
    ...(doc.versions.length >= 2 ? [{ key: 'plan-diff', label: view?.isDiff ? 'Text' : '± Diff', hotkey: 'd', run: () => fx.plans.showVersion(doc.key, shown, !view?.isDiff) }] : []),
  ]
  return { primary: { key: 'plan-review', label: 'Review plan', tone: 'primary', run: () => fx.ui.zoom('plans') }, quick, menu }
}

/** Chips de versiones (`v1 v2`); la versión mostrada va en violeta. */
function versionChips(ctx: Ctx, doc: PlanDoc): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, fx } = ctx
  const { view, shown } = shownVersion(ctx, doc)
  return (
    <Box flexDirection="row" columnGap={1}>
      {doc.versions.map(version => (
        <Button key={`v:${doc.key}:${version.n}`} plain onPress={later(() => fx.plans.showVersion(doc.key, version.n, false))}>
          <Text color={version.n === shown && !view?.isDiff ? p.accent : p.muted}>{`v${version.n}`}</Text>
        </Button>
      ))}
    </Box>
  )
}

/** Texto de la versión elegida o el diff con la anterior, en el color de cada línea. */
function body(ctx: Ctx, doc: PlanDoc, maxLines: number): Tree {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  const { view, shown } = shownVersion(ctx, doc)
  const version = doc.versions[shown - 1]
  if (!version) return <Text color={p.muted}>No versions.</Text>
  const previous = doc.versions[shown - 2]
  if (view?.isDiff && previous) {
    return (
      <Box flexDirection="column">
        <Text color={p.muted}>{`DIFF v${previous.n} → v${version.n}`}</Text>
        {lineDiff(previous.content, version.content).slice(0, maxLines).map(line => (
          <Text color={line.sign === '+' ? p.added : line.sign === '-' ? p.deleted : p.muted} wrap="wrap">{`${line.sign} ${line.text}`}</Text>
        ))}
      </Box>
    )
  }
  return (
    <Box flexDirection="column">
      <Text color={p.muted}>{`v${version.n} · ${version.source}`}</Text>
      {version.content.split('\n').slice(0, maxLines).map(line => {
        const isHeading = /^#{1,6}\s/.test(line)
        return <Text color={isHeading ? p.accent : p.text} bold={isHeading} wrap="wrap">{line || ' '}</Text>
      })}
    </Box>
  )
}

function detail(ctx: Ctx, doc: PlanDoc, width: number): Tree[] {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  return [
    doc.task ? <Text color={p.muted} wrap="truncate-end">{clip(doc.task.replace(/\s+/g, ' '), width * 2)}</Text> : null,
    versionChips(ctx, doc),
    body(ctx, doc, 8),
    doc.comments.length > 0
      ? (
          <Box flexDirection="column">
            <Text color={p.muted}>COMMENTS</Text>
            {doc.comments.slice(-3).map(comment => <Text color={p.muted} wrap="truncate-end">{`v${comment.version}: ${comment.text}`}</Text>)}
          </Box>
        )
      : null,
  ]
}

function viewer(ctx: Ctx, doc: PlanDoc): { title: string; body: Tree } {
  const { Box, Text } = ctx.ui
  const { p } = ctx
  return {
    title: `${doc.agent} · ${STATUS_LABEL[doc.status]}`,
    body: (
      <Box flexDirection="column">
        <Text color={p.muted} wrap="wrap">Reviewing only records your decision: nothing is sent to the agent and its mode or permissions do not change.</Text>
        {versionChips(ctx, doc)}
        {body(ctx, doc, 5000)}
        {doc.comments.map(comment => <Text color={p.muted} wrap="wrap">{`v${comment.version}: ${comment.text}`}</Text>)}
      </Box>
    ),
  }
}

export function plansView(ctx: Ctx): Tree {
  const { Text } = ctx.ui
  const { p, vm } = ctx
  const plans = vm.snap?.plans ?? []
  return listDetail<PlanDoc>(ctx, {
    tab: 'plans',
    items: plans,
    total: plans.length,
    keyOf: doc => doc.key,
    head,
    toolbar: <Text color={p.muted} wrap="truncate-end">Reviewing only records your decision · nothing is sent to the agent</Text>,
    row,
    strip,
    actions,
    detail,
    viewer,
    empty: 'No plans yet. Claude plans (ExitPlanMode) and ACC-PLAN-BEGIN/END blocks from agents registered in Plan mode appear here.',
  })
}
