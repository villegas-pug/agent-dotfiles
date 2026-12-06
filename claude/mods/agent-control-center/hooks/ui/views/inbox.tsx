// Pestaña Inbox: solicitudes de agentes bloqueados. Solo hay botones para diálogos reconocidos;
// las opciones que amplían permisos se muestran atenuadas y sin botón. La sesión anfitriona no se responde aquí.
// Pulsar una fila selecciona y abre su detalle (el detalle es el propósito de la pestaña): las opciones y el aviso
// de la sesión anfitriona nunca quedan tras un segundo clic.
import type { Choice, InboxRequest } from '../../../types'
import { clip, formatAge, padEnd } from '../../util'
import type { ActionItem, ActionSet } from '../action-bar'
import { section } from '../disclosure'
import { listDetail } from '../list-detail'
import { banner, later, plainLine, type Ctx, type Tree } from '../sections'

const KIND_LABEL = { permission: 'PERMISSION', question: 'QUESTION', planApproval: 'PLAN APPROVAL', unrecognized: 'UNRECOGNIZED' } as const

function head(_ctx: Ctx, width: number): string {
  return `   ${padEnd('AGENT', Math.max(8, Math.min(22, width - 26)))} ${padEnd('KIND', 14)} AGE`
}

function row(ctx: Ctx, request: InboxRequest, isSelected: boolean, width: number): Tree {
  const { Text, Button } = ctx.ui
  const { p, act, vm } = ctx
  return (
    <Button key={`req:${request.id}`} plain onPress={later(() => act.select('inbox', request.id))}>
      <Text wrap="truncate-end" backgroundColor={isSelected ? p.surface : undefined}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸' : ' '}</Text>
        <Text color={p.modified}>■ </Text>
        <Text color={p.text} bold={isSelected}>{padEnd(request.agent, Math.max(8, Math.min(22, width - 26)))}</Text>
        <Text color={request.kind === 'unrecognized' ? p.muted : p.modified}>{` ${padEnd(KIND_LABEL[request.kind], 14)} `}</Text>
        <Text color={p.muted}>{formatAge(request.ts, vm.now)}</Text>
      </Text>
    </Button>
  )
}

function optionButton(ctx: Ctx, request: InboxRequest, choice: Choice, isAnswerable: boolean): Tree {
  const { Text, Button } = ctx.ui
  const { p } = ctx
  const text = `${choice.index}. ${choice.label}`
  if (!isAnswerable || !choice.isAllowed) {
    return <Text color={p.muted} dimColor wrap="wrap">{`  ${text}${choice.reason ? `  — ${choice.reason}` : ''}`}</Text>
  }
  const color = choice.role === 'approveOnce' ? p.added : choice.role === 'reject' ? p.deleted : p.text
  return (
    <Button key={`opt:${request.id}:${choice.index}`} variant={choice.role === 'approveOnce' ? 'primary' : 'secondary'} onPress={later(() => ctx.fx.inbox.requestAnswer(request.id, choice.index))}>
      <Text color={color}>{text}</Text>
    </Button>
  )
}

function strip(ctx: Ctx, request: InboxRequest): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  return (
    <Text wrap="truncate-end">
      <Text color={p.modified}>■ </Text>
      <Text color={p.text} bold>{request.agent}</Text>
      <Text color={p.muted}>{` · ${request.harness} · ${KIND_LABEL[request.kind]}${request.question ? ` · ${clip(request.question.replace(/\s+/g, ' '), 60)}` : ''}`}</Text>
    </Text>
  )
}

function actions(ctx: Ctx, request: InboxRequest): ActionSet {
  const { act, fx, vm } = ctx
  const quick: ActionItem[] = vm.snap?.orchestrator ? [{ key: 'req-ask', label: '? Ask orchestrator', hotkey: 'a', run: () => fx.inbox.askAbout(request.id) }] : []
  return { primary: { key: 'req-focus', label: '⇥ Open pane', hotkey: 'f', tone: 'primary', run: () => act.focus(request.terminalId || request.paneId) }, quick, menu: [] }
}

function detail(ctx: Ctx, request: InboxRequest, width: number): Tree[] {
  const { Box, Text } = ctx.ui
  const { p, vm } = ctx
  const isHost = vm.snap?.hostPane === request.paneId
  const isAnswerable = !isHost && !request.withheld && request.kind !== 'unrecognized'
  const screenTail = request.screen.split('\n').filter(line => line.trim()).slice(-14)
  return [
    isHost ? banner(ctx, 'info', 'This is the current Claude Code session: answer in its own dialog.') : null,
    request.withheld ? banner(ctx, 'warning', request.withheld) : null,
    request.kind === 'unrecognized'
      ? banner(ctx, 'warning', 'Dialog not recognized exactly: no answer buttons. Review the screen and answer in the pane.')
      : null,
    request.question ? <Text color={p.text} bold wrap="wrap">{request.question}</Text> : null,
    request.detail.length > 0
      ? <Box flexDirection="column">{request.detail.map(line => <Text color={p.muted} wrap="wrap">{clip(line, 300)}</Text>)}</Box>
      : null,
    request.options.length > 0
      ? <Box flexDirection="column">{request.options.map(choice => optionButton(ctx, request, choice, isAnswerable))}</Box>
      : (
          <Box flexDirection="column">
            <Text color={p.muted}>SCREEN</Text>
            {screenTail.map(line => <Text color={p.text} wrap="truncate-end">{line}</Text>)}
          </Box>
        ),
    section(ctx, 'inbox:ids', 'IDs & source', `${request.paneId} · ${request.rule ?? '?'}`, [
      plainLine(ctx, '  Pane', request.paneId, 12),
      plainLine(ctx, '  Rule', request.rule ?? '?', 12),
      plainLine(ctx, '  Seq', String(request.seq ?? '?'), 12),
    ], width),
  ]
}

export function inboxView(ctx: Ctx): Tree {
  const { p, vm } = ctx
  const { Text } = ctx.ui
  const requests = vm.snap?.requests ?? []
  return listDetail<InboxRequest>(ctx, {
    tab: 'inbox',
    items: requests,
    total: requests.length,
    keyOf: request => request.id,
    head,
    toolbar: <Text color={p.muted} wrap="truncate-end">Pick a request · every answer needs your confirmation</Text>,
    row,
    strip,
    actions,
    detail,
    viewer: null,
    empty: '✔ No pending requests. Blocked agents appear here.',
  })
}
