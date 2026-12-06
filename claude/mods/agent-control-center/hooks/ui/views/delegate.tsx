// Pestaña Delegate (+ New): formulario compacto. Cada valor es un botón que alterna o edita y los valores fluyen
// en filas (según el ancho) en lugar de una fila por campo. Lo avanzado (solo lectura, Bypass) está plegado,
// salvo cuando el modo o el permiso lo vuelven relevante: una advertencia de seguridad nunca queda oculta.
// Nada se lanza sin revisar y confirmar; Bypass pide su propia confirmación.
import type { AgentDraft } from '../../../types'
import type { CycleField, TextField, ToggleField } from '../../features/delegate'
import { clip } from '../../util'
import { bottomArea } from '../chrome'
import { banner, later, type Ctx, type Tree } from '../sections'

/** Valor editable: `Nombre: valor` como botón (clic = alternar o editar). */
function value(ctx: Ctx, key: string, name: string, text: string, onPress: () => Promise<void>): Tree {
  const { Text, Button } = ctx.ui
  const { p } = ctx
  return (
    <Button key={key} plain onPress={later(onPress)}>
      <Text wrap="truncate-end">
        <Text color={p.muted}>{`${name}: `}</Text>
        <Text color={text ? p.text : p.muted}>{text || '—'}</Text>
      </Text>
    </Button>
  )
}

function action(ctx: Ctx, key: string, label: string, hotkey: string | undefined, run: () => Promise<unknown>, tone: 'normal' | 'ok' | 'danger' = 'normal'): Tree {
  const { Text, Button } = ctx.ui
  const { p } = ctx
  const color = tone === 'ok' ? p.added : tone === 'danger' ? p.deleted : p.incoming
  return <Button key={key} hotkey={hotkey} onPress={later(run)}><Text color={color}>{label}</Text></Button>
}

function agentEditor(ctx: Ctx, agent: AgentDraft, index: number): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, pui, fx, cols } = ctx
  const info = vm.delegate.harnesses[agent.harness]
  const cycleKey = (field: CycleField) => () => fx.delegate.cycleField(index, field)
  const textKey = (field: TextField) => () => fx.delegate.editText(index, field)
  const toggleKey = (field: ToggleField) => () => fx.delegate.toggle(index, field)
  const isFreeModel = info?.modelInput === 'free'
  const isForced = agent.mode === 'Plan' || agent.permission === 'Bypass'
  const sectionId = 'delegate:advanced'
  const isAdvancedOpen = isForced || pui.sections[sectionId] === true
  const harnessText = `${agent.harness}${info ? ` ${info.version ?? '(not installed)'} · ${info.auth}` : ''}`
  const clipTo = (text: string, share: number) => clip(text.replace(/\n/g, ' ⏎ '), Math.max(20, Math.floor(cols * share)))
  return (
    <Box flexDirection="column">
      <Text color={p.accent} bold>{`▸ ${agent.name || `Agent ${index + 1}`}`}</Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        {value(ctx, `d-name-${index}`, 'Name', agent.name, textKey('name'))}
        {value(ctx, `d-harness-${index}`, 'Harness', harnessText, cycleKey('harness'))}
        {value(ctx, `d-mode-${index}`, 'Mode', agent.mode, cycleKey('mode'))}
        {value(ctx, `d-perm-${index}`, 'Permission', agent.permission, cycleKey('permission'))}
      </Box>
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        {value(ctx, `d-model-${index}`, 'Model', agent.model || 'default', isFreeModel ? textKey('model') : cycleKey('model'))}
        {value(ctx, `d-effort-${index}`, 'Effort', agent.effort || 'default', cycleKey('effort'))}
        {value(ctx, `d-iso-${index}`, 'Isolation', agent.isolation, cycleKey('isolation'))}
      </Box>
      {value(ctx, `d-task-${index}`, 'Task', clipTo(agent.task, 0.9), textKey('task'))}
      {value(ctx, `d-deliv-${index}`, 'Deliverable', clipTo(agent.deliverable, 0.8), textKey('deliverable'))}
      <Box flexDirection="column">
        {isForced
          ? <Text color={p.accent}>▾ Advanced</Text>
          : <Button key="sec:delegate:advanced" plain onPress={later(() => fx.ui.toggleSection(sectionId))}><Text color={p.accent}>{isAdvancedOpen ? '▾ Advanced' : '▸ Advanced'}</Text></Button>}
        {isAdvancedOpen
          ? (
              <Box flexDirection="column">
                {agent.mode === 'Plan'
                  ? (
                      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
                        {value(ctx, `d-strict-${index}`, 'Read-only', agent.strict_read_only ? 'strict (verified)' : 'native Plan (approximate)', toggleKey('strict_read_only'))}
                        {!agent.strict_read_only
                          ? value(ctx, `d-approx-${index}`, 'Accept', agent.allow_plan_approximation ? 'yes, native Plan limits accepted' : 'no', toggleKey('allow_plan_approximation'))
                          : null}
                      </Box>
                    )
                  : <Text color={p.muted}>No extra options for this mode.</Text>}
                {agent.permission === 'Bypass'
                  ? (
                      <Box flexDirection="column">
                        {banner(ctx, 'warning', 'Bypass skips approvals and sandbox. It needs this authorization and a second confirmation at launch.')}
                        {value(ctx, `d-bypass-${index}`, 'Authorize', agent.confirm_bypass ? 'yes' : 'no', toggleKey('confirm_bypass'))}
                      </Box>
                    )
                  : null}
              </Box>
            )
          : null}
      </Box>
      {info?.notes.length ? <Text color={p.muted} wrap="truncate-end">{info.notes.join(' ')}</Text> : null}
      <Box flexDirection="row" columnGap={1}>
        {action(ctx, `d-remove-${index}`, '✕ Remove', undefined, () => fx.delegate.removeAgent(index), 'danger')}
      </Box>
    </Box>
  )
}

function reviewPanel(ctx: Ctx): Tree {
  const { Box, Text } = ctx.ui
  const { p, vm, fx } = ctx
  const pending = vm.delegate.review
  if (!pending) return null
  return (
    <Box flexDirection="column">
      <Text color={p.muted}>{`PLAN · ${pending.strategy} · ${pending.token.slice(0, 12)}`}</Text>
      {pending.lines.map(line => <Text color={line.includes(': check →') ? p.modified : p.text} wrap="wrap">{`• ${line}`}</Text>)}
      {pending.bypass.length > 0 ? banner(ctx, 'warning', `Bypass: ${pending.bypass.join(', ')}`) : null}
      {action(ctx, 'd-launch', '▶ Launch…', 'l', fx.delegate.requestLaunch, 'ok')}
    </Box>
  )
}

export function delegateView(ctx: Ctx): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, fx } = ctx
  const form = vm.delegate
  if (!vm.snap?.hostPane) return <Text color={p.muted}>Delegate needs this Claude Code session to run inside a Herdr pane.</Text>
  const selected = form.agents[form.selected] ?? null
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        {value(ctx, 'd-objective', 'Objective', clip(form.objective.replace(/\n/g, ' ⏎ '), Math.max(20, Math.floor(ctx.cols * 0.6))), () => fx.delegate.editText(null, 'objective'))}
        {value(ctx, 'd-strategy', 'Strategy', form.strategy, fx.delegate.cycleStrategy)}
      </Box>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        <Text color={p.muted}>{`AGENTS ${form.agents.length}`}</Text>
        {form.agents.map((agent, i) => (
          <Button key={`d-agent-${i}`} plain onPress={later(() => fx.delegate.selectAgent(i))}>
            <Text wrap="truncate-end">
              <Text color={i === form.selected ? p.accent : p.muted}>{i === form.selected ? '▸' : ' '}</Text>
              <Text color={p.text} bold={i === form.selected}>{agent.name || `Agent ${i + 1}`}</Text>
              <Text color={p.muted}>{` ${agent.harness}·${agent.mode}`}</Text>
              {agent.permission === 'Bypass' ? <Text color={p.deleted}> ·Bypass</Text> : null}
            </Text>
          </Button>
        ))}
        {action(ctx, 'd-add', '+ Agent', 'n', fx.delegate.addAgent)}
        {form.agents.length > 0 ? action(ctx, 'd-discover', '⌕ Discover', 'd', fx.delegate.discover) : null}
        {form.agents.length > 0 ? action(ctx, 'd-review', '✔ Review plan', 'v', fx.delegate.review, 'ok') : null}
        {form.agents.length > 0 ? action(ctx, 'd-reset', 'Clear', undefined, fx.delegate.reset) : null}
      </Box>
      {form.error ? banner(ctx, 'error', form.error) : null}
      {reviewPanel(ctx)}
      {selected
        ? agentEditor(ctx, selected, form.selected)
        : <Text color={p.muted} wrap="wrap">Add an agent (n). Values are buttons: click to cycle or edit. Discover (d) loads models and permissions; Review (v) validates before anything starts.</Text>}
      {bottomArea(ctx)}
    </Box>
  )
}
