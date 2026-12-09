// Secciones del panel. Funciones puras de (elementos, paleta, view-model) → árbol.
import type { Elements, RenderSurface } from 'claude-code'
import type { Confirm, Drift, HandoffRow, Notice, Preview, Provenance } from '../../types'
import type { Actions } from '../actions'
import { parseBody } from '../store/format'
import { clip, formatAge } from '../util'
import { toneColor, type Palette } from './palette'

export type Ui = Pick<Elements[RenderSurface], 'Box' | 'Text' | 'Button' | 'Input'>

export type Vm = {
  rows: HandoffRow[]
  selected: string | null
  drift: Drift | null
  preview: Preview | null
  confirm: Confirm
  notice: Notice
  busy: string | null
  current: { branch: string | null; head: string | null } | null
  now: number
}

export type Ctx = { ui: Ui; p: Palette; vm: Vm; act: Actions; inner: number; projectLabel: string; version: string }

/** Ejecuta trabajo largo sin bloquear el press (el motor mide el presupuesto del handler). */
const later = (work: () => Promise<unknown>) => () => {
  void work().catch(() => undefined)
}

const PROVENANCE_STYLE: Record<Provenance, { glyph: string; key: 'added' | 'accent' | 'modified' }> = {
  verified: { glyph: '✓', key: 'added' },
  approved: { glyph: '◆', key: 'accent' },
  inferred: { glyph: '~', key: 'modified' },
}

export function divider({ ui, p, inner }: Ctx) {
  const { Text } = ui
  return <Text color={p.border}>{'─'.repeat(Math.max(1, inner))}</Text>
}

function label(ctx: Ctx, text: string) {
  const { Text } = ctx.ui
  return <Text color={ctx.p.muted}>{text}</Text>
}

export function header(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Text>
        <Text color={p.accent} bold>◆ Session Handoff</Text>
        <Text color={p.muted}>{` / ${clip(ctx.projectLabel, Math.max(8, ctx.inner - 30))}`}</Text>
      </Text>
      <Box flexDirection="row" gap={1}>
        {vm.busy ? <Text color={p.incoming}>{`◌ ${vm.busy}`}</Text> : null}
        <Button key="close" dimColor onPress={later(act.closePane)}>✕ Close</Button>
      </Box>
    </Box>
  )
}

export function banner(ctx: Ctx) {
  const { Box, Text } = ctx.ui
  const notice = ctx.vm.notice
  if (!notice) return null
  const color = toneColor(ctx.p, notice.tone)
  const glyph = notice.tone === 'info' ? 'i' : notice.tone === 'success' ? '✔' : notice.tone === 'warning' ? '⚠' : '✖'
  return (
    <Box backgroundColor={ctx.p.surface} flexDirection="row">
      <Text color={color}>{'▍'}</Text>
      <Text color={color}>{`${glyph} `}</Text>
      <Text color={ctx.p.text} wrap="wrap">{notice.text}</Text>
    </Box>
  )
}

function freshness(ctx: Ctx, row: HandoffRow): { text: string; color: string } {
  const { p, vm } = ctx
  if (row.status === 'checkpoint') return { text: 'auto', color: p.muted }
  if (!row.head || !vm.current?.head) return { text: '', color: p.muted }
  return row.head === vm.current.head ? { text: '✓ same HEAD', color: p.added } : { text: '↻ HEAD differs', color: p.modified }
}

function rowView(ctx: Ctx, row: HandoffRow) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const isSelected = vm.selected === row.id
  const fresh = freshness(ctx, row)
  const branch = row.branch ? `⎇ ${clip(row.branch, 18)}` : ''
  const compact = ctx.inner < 54
  return (
    <Button key={`row:${row.id}`} plain onPress={later(() => act.select(row.id))}>
      <Box flexDirection="row" gap={1}>
        <Text color={isSelected ? p.accent : p.muted}>{isSelected ? '▸' : row.status === 'checkpoint' ? '◌' : '●'}</Text>
        <Text color={isSelected ? p.text : p.muted} bold={isSelected} wrap="truncate-end">{clip(row.name, compact ? 18 : 26)}</Text>
        <Text color={p.muted}>{formatAge(row.updatedAt, vm.now)}</Text>
        {compact ? null : <Text color={p.outgoing}>{branch}</Text>}
        <Text color={fresh.color}>{fresh.text}</Text>
      </Box>
    </Button>
  )
}

function driftView(ctx: Ctx) {
  const { Box, Text } = ctx.ui
  const { p, vm } = ctx
  if (!vm.drift) return null
  const color = vm.drift.level === 'fresh' ? p.added : vm.drift.level === 'changed' ? p.modified : p.deleted
  const glyph = vm.drift.level === 'fresh' ? '✓' : '⚠'
  return (
    <Box flexDirection="column">
      <Text color={color}>{`${glyph} ${vm.drift.level.toUpperCase()}${vm.drift.level === 'fresh' ? '' : ' · revalidate before trusting this context'}`}</Text>
      {vm.drift.notes.slice(0, 5).map(note => <Text color={p.muted} wrap="truncate-end">{`  ${clip(note, Math.max(10, ctx.inner - 4))}`}</Text>)}
    </Box>
  )
}

function confirmRow(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const pending = vm.confirm
  if (!pending) return null
  const color = pending.kind === 'delete' ? p.deleted : p.modified
  return (
    <Box flexDirection="column">
      <Text color={color} wrap="wrap">{`? ${pending.summary}`}</Text>
      {pending.notes.slice(0, 4).map(note => <Text color={p.muted} wrap="truncate-end">{`  ${clip(note, Math.max(10, ctx.inner - 4))}`}</Text>)}
      <Box flexDirection="row" gap={1}>
        <Button key="confirm" hotkey="y" variant="primary" autoFocus onPress={later(act.confirmPending)}>
          {pending.kind === 'delete' ? '✔ Delete' : '✔ Resume anyway'}
        </Button>
        <Button key="cancel" hotkey="n" onPress={later(act.cancelConfirm)}>✕ Cancel</Button>
      </Box>
    </Box>
  )
}

export function listView(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const selected = vm.rows.find(row => row.id === vm.selected) ?? null
  const isBusy = vm.busy !== null
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1}>
        <Button key="save" hotkey="s" variant="primary" onPress={later(act.startSave)}>＋ Save handoff</Button>
      </Box>
      {divider(ctx)}
      {vm.rows.length === 0
        ? <Text color={p.muted} wrap="wrap">No handoffs for this project yet. Save one to continue this work in a clean session.</Text>
        : <Box flexDirection="column">{vm.rows.map(row => rowView(ctx, row))}</Box>}
      {selected ? driftView(ctx) : null}
      {confirmRow(ctx)}
      {selected && !vm.confirm && !isBusy
        ? (
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            <Button key="resume" hotkey="r" variant="primary" onPress={later(act.requestResume)}>↺ Resume</Button>
            <Button key="preview" hotkey="p" onPress={later(act.openSelectedPreview)}>Preview / Edit</Button>
            {selected.status === 'ready' ? <Button key="update" hotkey="u" onPress={later(act.startUpdate)}>⟳ Update</Button> : null}
            <Button key="delete" hotkey="d" dimColor onPress={later(act.requestDelete)}>🗑 Delete</Button>
          </Box>
        )
        : null}
    </Box>
  )
}

/** Resumen de una sección del borrador: título, procedencia y primeras líneas. */
function sectionView(ctx: Ctx, section: { title: string; body: string; provenance: Provenance }, index: number) {
  const { Box, Text, Button } = ctx.ui
  const { p, act } = ctx
  const style = PROVENANCE_STYLE[section.provenance]
  const lines = section.body.split('\n').filter(Boolean)
  const width = Math.max(10, ctx.inner - 4)
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={p.text} bold>{section.title}</Text>
          <Text color={p[style.key]}>{` ${style.glyph} ${section.provenance}`}</Text>
        </Text>
        <Button key={`drop:${index}`} plain onPress={later(() => act.removeSection(index))}>
          <Text color={p.deleted}>✕ remove</Text>
        </Button>
      </Box>
      {lines.slice(0, 3).map(line => <Text color={p.muted} wrap="truncate-end">{`  ${clip(line, width)}`}</Text>)}
      {lines.length > 3 ? <Text color={p.muted}>{`  … +${lines.length - 3} lines`}</Text> : null}
    </Box>
  )
}

export function previewView(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const preview = vm.preview
  if (!preview) return <Text color={p.muted}>Nothing to preview.</Text>
  const parsed = parseBody(preview.draft)
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={p.accent}>{preview.isNew ? '✦ NEW HANDOFF' : '✦ HANDOFF'}</Text>
          <Text color={p.text}>{` ${clip(parsed.name || preview.meta.name, Math.max(8, ctx.inner - 18))}`}</Text>
        </Text>
        <Text color={p.muted}>{preview.meta.source === 'haiku' ? 'Haiku' : 'facts only'}</Text>
      </Box>
      <Text color={p.modified}>{preview.isNew ? '⚠ Draft — not saved yet. Press ✔ Save to keep it.' : '⚠ Changes are not saved until you press ✔ Save.'}</Text>
      <Box flexDirection="column" gap={1} overflowY="scroll">
        {parsed.sections.length === 0
          ? <Text color={p.modified}>Every section was removed. Reset to restore them.</Text>
          : parsed.sections.map((section, index) => sectionView(ctx, section, index))}
      </Box>
      {divider(ctx)}
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Button key="save" hotkey="s" variant="primary" onPress={later(() => act.confirmSave(false))}>✔ Save</Button>
        <Button key="continue" hotkey="c" onPress={later(() => act.confirmSave(true))}>⇢ Save & Continue</Button>
        <Button key="edit" hotkey="e" onPress={later(() => act.showView('edit'))}>Edit</Button>
        <Button key="reset" hotkey="r" dimColor onPress={later(act.resetDraft)}>↺ Reset</Button>
        <Button key="cancel" hotkey="x" dimColor onPress={later(act.cancelPreview)}>✕ Cancel</Button>
      </Box>
    </Box>
  )
}

export function editView(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, vm, act } = ctx
  const { Input } = ctx.ui
  return (
    <Box flexDirection="column" gap={1}>
      <Text color={p.accent}>✦ EDIT</Text>
      <Input
        key="draft"
        value={vm.preview?.draft ?? ''}
        rows={14}
        submitLabel="Done"
        autoFocus
        onInput={value => void act.setDraft(value).catch(() => undefined)}
        onSubmit={value => void act.setDraft(value).then(() => act.showView('preview')).catch(() => undefined)}
      />
      <Text color={p.muted} wrap="wrap">{'"# name" titles the handoff; each "## Title · verified|approved|inferred" starts a section.'}</Text>
      <Box flexDirection="row" gap={1}>
        <Button key="done" hotkey="d" variant="primary" onPress={later(() => act.showView('preview'))}>✔ Done</Button>
        <Button key="reset-edit" hotkey="r" dimColor onPress={later(act.resetDraft)}>↺ Reset</Button>
      </Box>
    </Box>
  )
}

export function footer(ctx: Ctx) {
  const { Text } = ctx.ui
  return <Text color={ctx.p.muted} wrap="truncate-end">{`Stored outside the repo · secrets are masked · v${ctx.version}`}</Text>
}
