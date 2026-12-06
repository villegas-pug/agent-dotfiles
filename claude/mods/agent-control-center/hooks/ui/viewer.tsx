// Visor: el único segundo nivel. Muestra la solicitud completa de un agente (plan, permiso o pregunta) con sus
// decisiones siempre arriba, o la salida de su panel. `← Back` (b) conserva selección, filtro y colapsos.
import type { InboxRequest } from '../../types'
import { agentEntries, requestWho } from '../domain/agent-tree'
import { clip } from '../util'
import { confirmBlock } from './chrome'
import { isAnswerable, KIND_TAG, selectedEntry } from './nexus'
import { PALETTE as p, stateColor } from './palette'
import { later, type Ctx, type Tree } from './sections'

/** Marco: título y botón de volver, un área fija con las decisiones y un único área con desplazamiento (`overflowY`, uno por árbol). */
function viewerFrame(ctx: Ctx, title: Tree, onBack: () => Promise<unknown>, backKey: string, top: Tree, body: Tree): Tree {
  const { Box, Button, Text } = ctx.ui
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        {title}
        <Button key={backKey} hotkey="b" onPress={later(onBack)}><Text color={p.muted}>← Back</Text></Button>
      </Box>
      {top}
      <Box flexDirection="column" overflowY="scroll">{body}</Box>
    </Box>
  )
}

/** Salida de un panel (hasta 500 líneas). */
export function outputViewer(ctx: Ctx): Tree {
  const { Text } = ctx.ui
  const { vm, act } = ctx
  if (!vm.output) return null
  const lines = vm.output.text.split('\n').slice(-500)
  return viewerFrame(
    ctx,
    <Text color={p.accent} bold wrap="truncate-end">{vm.output.title}</Text>,
    act.dismissOutput,
    'output-close',
    null,
    lines.map(line => <Text color={p.text} wrap="truncate-end">{line || ' '}</Text>),
  )
}

/** Decisiones de la solicitud. En un plan llevan nombre propio; la opción nativa que se enviará queda a la vista. */
function decisions(ctx: Ctx, request: InboxRequest): Tree {
  const { Box, Text, Button, Progress } = ctx.ui
  const { act, vm } = ctx
  if (vm.busy) return <Progress label={vm.busy.label} color={p.accent} />
  if (vm.confirm) return confirmBlock(ctx)
  const isPlan = request.kind === 'planApproval'
  const isOk = isAnswerable(ctx, request)
  return (
    <Box flexDirection="column">
      {request.options.map(choice => {
        const native = `${choice.index}. ${choice.label}`
        if (!isOk || !choice.isAllowed) return <Text color={p.muted} dimColor wrap="truncate-end">{`  ${native}${choice.reason ? ` — ${choice.reason}` : ''}`}</Text>
        const name = isPlan && choice.role === 'approveOnce' ? 'Approve plan' : isPlan && choice.role === 'reject' ? 'Reject' : null
        const color = choice.role === 'approveOnce' ? p.success : choice.role === 'reject' ? p.error : p.text
        return (
          <Button key={`opt:${request.id}:${choice.index}`} variant={choice.role === 'approveOnce' ? 'primary' : 'secondary'} onPress={later(() => act.requestAnswer(request.id, choice.index))}>
            <Text color={color} bold>{name ?? native}</Text>
            {name ? <Text color={p.muted}>{` · ${clip(native, 48)}`}</Text> : null}
          </Button>
        )
      })}
    </Box>
  )
}

/** Por qué no hay botones de respuesta (sesión anfitriona o diálogo sin reconocer): siempre queda Focus. */
function notices(ctx: Ctx, request: InboxRequest): Tree {
  const { Text } = ctx.ui
  if (ctx.vm.snap?.hostPane === request.paneId) return <Text color={p.accent} wrap="wrap">i This is the current session: answer in its own dialog.</Text>
  if (request.kind === 'unrecognized') return <Text color={p.attention} wrap="wrap">▲ Dialog not recognized exactly: no answer buttons. Read the screen and answer in the pane (Focus).</Text>
  return null
}

/** Solicitud completa del agente seleccionado: el plan entero (Markdown) o, si no hay plan, el texto del diálogo. */
export function reviewViewer(ctx: Ctx): Tree {
  const { Box, Text, Markdown } = ctx.ui
  const { vm, nav } = ctx
  const snap = vm.snap
  if (!snap || !vm.paneUi.isReviewing) return null
  const row = selectedEntry(ctx, agentEntries(snap, vm.paneUi))?.row
  const request = row?.request
  if (!row || !request) return null
  const who = requestWho(snap, request)
  const text = request.plan ?? request.screen
  return viewerFrame(
    ctx,
    <Text wrap="truncate-end">
      <Text color={stateColor(row.state)} bold>{KIND_TAG[row.state as keyof typeof KIND_TAG] ?? '■ REQUEST'}</Text>
      <Text color={p.text}>{` · ${who.name}`}</Text>
      <Text color={p.muted}>{` · ${who.context}`}</Text>
    </Text>,
    nav.closeReview,
    'review-close',
    <Box flexDirection="column">
      {notices(ctx, request)}
      {decisions(ctx, request)}
    </Box>,
    <Box flexDirection="column">
      {request.question ? <Text color={p.text} bold wrap="wrap">{request.question}</Text> : null}
      {request.plan ? <Markdown text={text} /> : text.split('\n').map(line => <Text color={p.text} wrap="wrap">{line || ' '}</Text>)}
      <Text color={p.muted} dimColor wrap="wrap">{`pane ${request.paneId} · terminal ${request.terminalId || '?'} · rule ${request.rule ?? '?'} · seq ${request.seq ?? '?'}`}</Text>
    </Box>,
  )
}
