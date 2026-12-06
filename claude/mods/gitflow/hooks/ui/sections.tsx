// Secciones del panel expandido. Funciones puras de (elementos, paleta, view-model) → árbol.
import type { Elements, RenderSurface } from 'claude-code'
import type { GitAction } from '../../types'
import type { Actions } from '../actions'
import { lintMessage } from '../ai/suggest'
import { ACTION_LABELS, type Gate } from '../domain/recommend'
import { isSelected, isSensitive } from '../domain/sensitive'
import { clip, formatAge, pad2, shortenPath } from '../util'
import type { ViewModel } from './model'
import { toneColor, type Palette } from './palette'

export type Ui = Pick<Elements[RenderSurface], 'Box' | 'Text' | 'Button' | 'Input' | 'Code' | 'Progress'>

export type Ctx = { ui: Ui; p: Palette; vm: ViewModel; act: Actions; inner: number; version: string }

const ACTION_ORDER: readonly GitAction[] = ['pull', 'commit', 'push', 'commitPush']

/** Color semántico de cada acción (relleno cuando es la recomendada). */
function actionColor(p: Palette, action: GitAction): string {
  if (action === 'pull') return p.incoming
  if (action === 'push' || action === 'publish') return p.outgoing
  if (action === 'discard') return p.deleted
  return p.accent
}

/** Ejecuta trabajo largo sin bloquear el press (el motor mide el presupuesto del handler). */
const later = (work: () => Promise<unknown>) => () => {
  void work().catch(() => undefined)
}

export function divider({ ui, p, inner }: Ctx) {
  const { Text } = ui
  return <Text color={p.border}>{'─'.repeat(Math.max(1, inner))}</Text>
}

function label(ctx: Ctx, text: string) {
  const { Text } = ctx.ui
  return <Text color={ctx.p.muted}>{text}</Text>
}

/** Fila de columnas: 3 en paneles anchos, apiladas en estrechos. */
function columns(ctx: Ctx, cells: ReturnType<typeof label>[]) {
  const { Box } = ctx.ui
  if (ctx.inner < 54) return <Box flexDirection="column" gap={1}>{cells}</Box>
  const width = Math.floor(ctx.inner / cells.length)
  return (
    <Box flexDirection="row">
      {cells.map(cell => <Box width={width} flexDirection="column">{cell}</Box>)}
    </Box>
  )
}

function statusBadge(ctx: Ctx): { glyph: string; text: string; color: string } {
  const { vm, p } = ctx
  if (vm.busy) return { glyph: '◌', text: vm.busy.action === 'fetch' ? 'FETCHING' : 'WORKING', color: p.incoming }
  if (vm.sync.phase === 'fetching') return { glyph: '◌', text: 'FETCHING', color: p.incoming }
  if (vm.sync.phase === 'offline') return { glyph: '⚠', text: 'OFFLINE', color: p.modified }
  if (vm.sync.phase === 'auth') return { glyph: '✖', text: 'AUTH', color: p.deleted }
  if (vm.counts.conflicts > 0 || vm.snap.inProgress) return { glyph: '✖', text: 'CONFLICT', color: p.deleted }
  return { glyph: '●', text: 'WATCHING', color: p.added }
}

export function header(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const badge = statusBadge(ctx)
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={p.muted} wrap="truncate-start">{shortenPath(vm.snap.root)}</Text>
        <Text color={p.muted}>{` GitFlow v${ctx.version}`}</Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={p.accent} bold>◆ GitFlow</Text>
          <Text color={p.muted}> / assistant</Text>
        </Text>
        <Box flexDirection="row" gap={1}>
          <Text color={badge.color}>{`${badge.glyph} ${badge.text}`}</Text>
          <Button key="close" dimColor onPress={later(act.closePane)}>✕ Close</Button>
        </Box>
      </Box>
    </Box>
  )
}

export function repoInfo(ctx: Ctx) {
  const { Box, Text } = ctx.ui
  const { p, vm } = ctx
  const branch = vm.snap.isDetached ? '(detached)' : vm.snap.branch ?? '(no branch)'
  return columns(ctx, [
    <Box flexDirection="column">{label(ctx, 'REPOSITORY')}<Text color={p.text} bold wrap="truncate-end">{vm.snap.name}</Text></Box>,
    <Box flexDirection="column">{label(ctx, 'BRANCH')}<Text color={vm.snap.isDetached ? p.modified : p.accent} wrap="truncate-end">{`⎇ ${branch}`}</Text></Box>,
    <Box flexDirection="column">{label(ctx, 'REMOTE')}<Text color={p.text} wrap="truncate-end">{vm.snap.remote ?? '—'}</Text></Box>,
  ])
}

export function workingTree(ctx: Ctx) {
  const { Box, Text } = ctx.ui
  const { p, vm } = ctx
  const cell = (sign: string, count: number, name: string, color: string) => (
    <Box flexDirection="column">
      <Text color={count > 0 ? color : p.muted} bold>{`${sign} ${pad2(count)}`}</Text>
      <Text color={p.muted}>{name}</Text>
    </Box>
  )
  return (
    <Box flexDirection="column">
      {label(ctx, 'WORKING TREE')}
      {columns(ctx, [
        cell('+', vm.counts.added, 'Added', p.added),
        cell('~', vm.counts.modified, 'Modified', p.modified),
        cell('-', vm.counts.deleted, 'Deleted', p.deleted),
      ])}
    </Box>
  )
}

function fetchStatus(ctx: Ctx): { text: string; color: string } {
  const { vm, p } = ctx
  const retry = Math.max(0, Math.round((vm.sync.nextFetchAt - vm.now) / 60_000))
  if (vm.snap.remote === null) return { text: 'no remote', color: p.muted }
  if (vm.sync.phase === 'fetching') return { text: 'fetching…', color: p.incoming }
  if (vm.sync.phase === 'offline') return { text: `offline · retry ~${retry}m`, color: p.modified }
  if (vm.sync.phase === 'auth') return { text: 'auth failed', color: p.deleted }
  return { text: `fetch: ${formatAge(vm.sync.lastFetchAt, vm.now)}`, color: p.muted }
}

export function banner(ctx: Ctx, tone: 'info' | 'success' | 'warning' | 'error', text: string) {
  const { Box, Text } = ctx.ui
  const color = toneColor(ctx.p, tone)
  const glyph = tone === 'info' ? 'i' : tone === 'success' ? '✔' : tone === 'warning' ? '⚠' : '✖'
  return (
    <Box backgroundColor={ctx.p.surface} flexDirection="row">
      <Text color={color}>{'▍'}</Text>
      <Text color={color}>{`${glyph} `}</Text>
      <Text color={ctx.p.text}>{text}</Text>
    </Box>
  )
}

export function remoteSync(ctx: Ctx) {
  const { Box, Text } = ctx.ui
  const { p, vm } = ctx
  const status = fetchStatus(ctx)
  const syncProblem = vm.sync.phase === 'auth' || vm.sync.phase === 'offline' || vm.sync.phase === 'error' ? vm.sync.message : null
  return (
    <Box flexDirection="column" gap={1}>
      {label(ctx, 'REMOTE SYNC')}
      <Box flexDirection="row" justifyContent="space-between" flexWrap="wrap">
        <Text>
          <Text color={p.incoming}>{`↓ ${vm.snap.behind} incoming`}</Text>
          <Text>{'    '}</Text>
          <Text color={p.outgoing}>{`↑ ${vm.snap.ahead} outgoing`}</Text>
          {vm.snap.upstream ? null : <Text color={p.muted}>{'  (no upstream)'}</Text>}
        </Text>
        <Text color={status.color}>{status.text}</Text>
      </Box>
      {syncProblem ? banner(ctx, vm.sync.phase === 'auth' ? 'error' : 'warning', syncProblem) : null}
      {vm.plan.banner ? banner(ctx, vm.plan.banner.tone, vm.plan.banner.text) : null}
    </Box>
  )
}

export function suggestedCommit(ctx: Ctx) {
  const { Box, Text, Button, Progress } = ctx.ui
  const { p, vm, act } = ctx
  const badge = vm.isEdited ? '· edited' : vm.isStale ? '· outdated' : vm.suggestion?.source === 'heuristic' ? '· local' : ''
  const warning = vm.message ? lintMessage(vm.message) : null
  const total = vm.snap.files.length
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={p.accent}>✦ SUGGESTED COMMIT</Text>
          <Text color={vm.isStale ? p.modified : p.muted}>{badge ? ` ${badge}` : ''}</Text>
        </Text>
        {total > 0 ? <Button key="regenerate" hotkey="r" dimColor={!vm.isStale} onPress={later(act.regenerate)}>Regenerate</Button> : null}
      </Box>
      {vm.isGenerating
        ? <Progress label="Analyzing changes…" color={p.accent} />
        : (
          <Box borderStyle="round" borderColor={p.border} paddingX={1} flexDirection="row" justifyContent="space-between">
            <Text color={vm.message ? p.text : p.muted} wrap="truncate-end">{vm.message ?? (total > 0 ? 'Press Regenerate to suggest a message' : 'Nothing to commit')}</Text>
            {total > 0 ? <Button key="edit" hotkey="e" onPress={() => act.showView('edit')}>Edit</Button> : null}
          </Box>
        )}
      {warning && vm.message ? <Text color={p.modified}>{`⚠ ${warning}`}</Text> : null}
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={p.muted}>{total === vm.selectedCount ? `${total} changed files` : `${total} changed files · ${vm.selectedCount} selected`}</Text>
        {total > 0 ? <Button key="files" hotkey="d" onPress={() => act.showView('files')}>View diff →</Button> : null}
      </Box>
    </Box>
  )
}

function actionButton(ctx: Ctx, action: GitAction, gate: Gate) {
  const { Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const { label: text, hotkey } = ACTION_LABELS[action]
  if (!gate.isEnabled) return <Text color={p.muted} dimColor>{`[ ${text} ]`}</Text>
  const isRecommended = vm.plan.recommended === action
  const color = actionColor(p, action)
  return (
    <Button key={action} hotkey={hotkey} variant={isRecommended ? 'primary' : 'secondary'} onPress={() => act.requestAction(action)}>
      {isRecommended
        ? <Text backgroundColor={color} color="#0B0E14" bold>{` ${text} `}</Text>
        : <Text color={color}>{text}</Text>}
    </Button>
  )
}

function confirmRow(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const pending = vm.confirm
  if (!pending) return null
  const isSecond = pending.step === 2
  return (
    <Box flexDirection="column">
      <Text color={actionColor(p, pending.action)} wrap="wrap">{`? ${pending.summary}`}</Text>
      {pending.warning ? <Text color={p.modified} wrap="wrap">{`⚠ ${pending.warning}`}</Text> : null}
      <Box flexDirection="row" gap={1}>
        <Button key="confirm" hotkey="y" variant="primary" autoFocus onPress={later(act.confirmAction)}>
          {pending.warning && !isSecond ? '✔ Confirm (1/2)' : pending.warning ? '✔ Confirm anyway (2/2)' : '✔ Confirm'}
        </Button>
        <Button key="cancel" hotkey="n" onPress={act.cancelAction}>✕ Cancel</Button>
      </Box>
    </Box>
  )
}

const FOCUS_HINTS: Record<string, string> = {
  regenerate: 'Ask Haiku for a fresh message (uses a few tokens; cached per diff)',
  edit: 'Edit the commit message by hand',
  files: 'Select files and inspect their diff',
  fetch: 'git fetch now: updates remote refs only, never your files',
  compact: 'Collapse to the status bar above the prompt',
  confirm: 'Run the operation described above',
  cancel: 'Cancel: nothing is changed',
}

/** Tooltip contextual: el elemento enfocado o, si no hay, la acción recomendada. */
function hintText(ctx: Ctx): string {
  const { vm } = ctx
  const key = vm.focusKey
  if (key && key in vm.plan.gates) {
    const gate = vm.plan.gates[key as GitAction]
    return gate.isEnabled ? gate.hint : gate.reason
  }
  if (key && FOCUS_HINTS[key]) return FOCUS_HINTS[key] ?? ''
  if (vm.plan.recommended) {
    const gate = vm.plan.gates[vm.plan.recommended]
    return `★ Recommended: ${ACTION_LABELS[vm.plan.recommended].label.replace(/^[↓↑] /, '')}${gate.isEnabled ? ` — ${gate.hint}` : ''}`
  }
  return vm.snap.files.length === 0 && vm.snap.ahead === 0 && vm.snap.behind === 0 ? '✔ Everything in sync' : 'No safe action available'
}

export function actionsRow(ctx: Ctx) {
  const { Box, Text, Button, Progress } = ctx.ui
  const { p, vm } = ctx
  if (vm.busy) return <Progress label={vm.busy.label} color={p.accent} />
  const confirm = confirmRow(ctx)
  if (confirm) return confirm
  const pushAction: GitAction = vm.snap.upstream || vm.snap.isDetached ? 'push' : 'publish'
  const order = ACTION_ORDER.map(action => (action === 'push' ? pushAction : action))
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {order.map(action => actionButton(ctx, action, vm.plan.gates[action]))}
        {actionButton(ctx, 'discard', vm.plan.gates.discard)}
      </Box>
      <Text color={p.muted} wrap="truncate-end">{hintText(ctx)}</Text>
      {vm.notice ? <Text color={toneColor(p, vm.notice.tone)} wrap="wrap">{`${vm.notice.tone === 'success' ? '✔' : vm.notice.tone === 'error' ? '✖' : '⚠'} ${vm.notice.text}`}</Text> : null}
      {vm.notice?.undoSha
        ? <Button key="undo" hotkey="z" onPress={() => ctx.act.requestAction('undo')}>{ACTION_LABELS.undo.label}</Button>
        : null}
    </Box>
  )
}

export function footer(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const isHealthy = vm.sync.phase === 'idle' || vm.sync.phase === 'fetching'
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between" flexWrap="wrap">
        <Text>
          <Text color={isHealthy ? p.added : p.modified}>● </Text>
          <Text color={p.muted}>{isHealthy ? 'Git monitoring active' : 'Monitoring · remote unreachable'}</Text>
        </Text>
        <Box flexDirection="row" gap={1}>
          <Button key="fetch" hotkey="f" dimColor onPress={later(act.fetchManually)}>↻ Fetch</Button>
          <Button key="compact" hotkey="g" dimColor onPress={later(act.closePane)}>⤡ Compact</Button>
        </Box>
      </Box>
      {ctx.inner >= 70
        ? <Text color={p.muted} dimColor wrap="truncate-end">keys: p pull · c commit · u push · a commit&push · x discard · z undo · r regenerate · e edit · d diff · f fetch · g compact</Text>
        : null}
    </Box>
  )
}

const KIND_GLYPH = { added: '+', modified: '~', deleted: '-', renamed: '→', conflict: '!' } as const

export function filesView(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const kindColor = { added: p.added, modified: p.modified, deleted: p.deleted, renamed: p.modified, conflict: p.deleted }
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Button key="back" hotkey="b" onPress={() => act.showView('summary')}>← Back</Button>
        <Text color={p.muted}>{`${vm.selectedCount}/${vm.snap.files.length} selected`}</Text>
      </Box>
      <Box flexDirection="column" overflowY="scroll">
        {vm.snap.files.slice(0, 300).map(file => {
          const checked = isSelected(file.path, vm.toggled)
          return (
            <Box flexDirection="row" gap={1}>
              <Button key={`sel:${file.path}`} plain onPress={() => act.toggleFile(file.path)}>
                <Text color={checked ? p.accent : p.muted}>{checked ? '[x]' : '[ ]'}</Text>
              </Button>
              <Text color={kindColor[file.kind]}>{KIND_GLYPH[file.kind]}</Text>
              <Button key={`diff:${file.path}`} plain onPress={later(() => act.openFileDiff(file.path))}>
                <Text color={p.text}>{clip(file.origPath ? `${file.origPath} → ${file.path}` : file.path, Math.max(10, ctx.inner - 22))}</Text>
              </Button>
              {isSensitive(file.path) ? <Text color={p.modified}>⚠ sensitive</Text> : null}
              {!file.isUntracked && file.kind !== 'conflict' && file.kind !== 'added'
                ? <Button key={`discard:${file.path}`} plain onPress={() => act.requestAction('discard', [file.path])}>
                    <Text color={p.deleted}>↺</Text>
                  </Button>
                : null}
            </Box>
          )
        })}
      </Box>
    </Box>
  )
}

export function diffView(ctx: Ctx) {
  const { Box, Text, Button, Code } = ctx.ui
  const { p, vm, act } = ctx
  const diff = vm.diff
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1}>
        <Button key="back-files" hotkey="b" onPress={() => act.showView('files')}>← Files</Button>
        <Text color={p.text} wrap="truncate-start">{diff?.path ?? ''}</Text>
      </Box>
      <Box flexDirection="column" overflowY="scroll">
        {diff?.patch
          ? <Code source={diff.patch} format="diff" path={diff.path} wrap="truncate-end" />
          : <Text color={p.muted}>{diff?.note ?? 'No diff'}</Text>}
      </Box>
    </Box>
  )
}

export function editView(ctx: Ctx) {
  const { Box, Text, Input, Button } = ctx.ui
  const { p, vm, act } = ctx
  return (
    <Box flexDirection="column" gap={1}>
      <Text color={p.accent}>✦ EDIT COMMIT MESSAGE</Text>
      <Input key="draft" label="Message" value={vm.message ?? ''} placeholder="type(scope): description" submitLabel="Save" autoFocus onSubmit={value => void act.saveDraft(value)} />
      <Text color={p.muted}>Conventional Commits: feat, fix, docs, style, refactor, perf, test, build, ci, chore</Text>
      <Button key="cancel-edit" onPress={() => act.showView('summary')}>Cancel</Button>
    </Box>
  )
}
