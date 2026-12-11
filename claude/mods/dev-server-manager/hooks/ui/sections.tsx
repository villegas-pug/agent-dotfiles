// Secciones del panel. Funciones puras de (elementos, paleta, contexto) → árbol, como en GitFlow.
import type { Elements, RenderSurface } from 'claude-code'
import type { Candidate, Conflict, Draft, LogsView, Notice, ProjectView, ServiceConfig, ServiceView } from '../../types'
import type { Actions } from '../actions'
import { clip, formatUptime } from '../util'
import { statusColor, STATUS_GLYPH, STATUS_LABEL, toneColor, type Palette } from './palette'

export type Ui = Pick<Elements[RenderSurface], 'Box' | 'Text' | 'Button' | 'Input'>

export type Ctx = {
  ui: Ui
  p: Palette
  act: Actions
  inner: number
  version: string
  onExit: 'keep' | 'stop'
  project: ProjectView
  services: ServiceView[]
  conflict: Conflict | null
  notice: Notice
  busy: string | null
  now: number
}

/** Líneas de log visibles a la vez: la cola reciente basta para diagnosticar. */
const VISIBLE_LOG_LINES = 28

/** Ejecuta trabajo largo sin bloquear el press (el motor mide el presupuesto del handler). */
const later = (work: () => Promise<unknown>) => () => {
  void work().catch(() => undefined)
}

export function divider({ ui, p, inner }: Ctx) {
  const { Text } = ui
  return <Text color={p.border}>{'─'.repeat(Math.max(1, inner))}</Text>
}

const viewOf = (ctx: Ctx, id: string): ServiceView => ctx.services.find(view => view.id === id) ?? { id, status: 'stopped' }

function overallBadge(ctx: Ctx): { glyph: string; text: string; color: string } {
  const { p, services, project, busy } = ctx
  if (busy) return { glyph: '◌', text: 'WORKING', color: p.incoming }
  const total = project.services.length
  if (total === 0) return { glyph: '○', text: 'NO SERVICES', color: p.muted }
  if (services.some(view => view.status === 'error')) return { glyph: '✖', text: 'ERROR', color: p.deleted }
  const running = services.filter(view => view.status === 'running').length
  if (services.some(view => view.status === 'starting')) return { glyph: '◌', text: `STARTING ${running}/${total}`, color: p.incoming }
  if (services.some(view => view.status === 'stopping')) return { glyph: '◌', text: 'STOPPING', color: p.modified }
  if (running === 0) return { glyph: '○', text: 'IDLE', color: p.muted }
  return { glyph: '●', text: `${running}/${total} RUNNING`, color: running === total ? p.added : p.modified }
}

export function header(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, project, act } = ctx
  const badge = overallBadge(ctx)
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={p.muted} wrap="truncate-start">{project.root}</Text>
        <Text color={p.muted}>{` Dev Servers v${ctx.version}`}</Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Text>
          <Text color={p.accent} bold>◆ Dev Servers</Text>
          <Text color={p.muted}>{` / ${project.name}`}</Text>
        </Text>
        <Box flexDirection="row" gap={1}>
          <Text color={badge.color}>{`${badge.glyph} ${badge.text}`}</Text>
          <Button key="close" dimColor onPress={later(act.closePane)}>✕ Close</Button>
        </Box>
      </Box>
    </Box>
  )
}

const NOTICE_GLYPH = { info: '·', success: '✓', warning: '⚠', error: '✖' } as const

export function noticeLine(ctx: Ctx) {
  const { Text } = ctx.ui
  const { notice, p } = ctx
  if (!notice) return null
  return <Text color={toneColor(p, notice.tone)}>{`${NOTICE_GLYPH[notice.tone]} ${notice.text}`}</Text>
}

export function staleBanner(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, project, act } = ctx
  if (!project.staleReason) return null
  return (
    <Box flexDirection="row" gap={1}>
      <Text color={p.modified} wrap="truncate-end">{`⚠ ${project.staleReason}: saved commands may be outdated`}</Text>
      <Button key="stale-redetect" onPress={later(act.detect)}>↻ Re-detect</Button>
    </Box>
  )
}

export function conflictBanner(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, conflict, act, project } = ctx
  if (!conflict) return null
  const name = project.services.find(service => service.id === conflict.id)?.name ?? conflict.id
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={p.modified} paddingX={1}>
      <Text color={p.modified} wrap="truncate-end">{`⚠ ${name}: port :${conflict.port} is in use by ${conflict.name} (PID ${conflict.pid})`}</Text>
      <Text color={p.muted}>{conflict.isManaged ? 'It is another service of this project.' : 'It is not managed by this mod, so it was not touched.'}</Text>
      <Box flexDirection="row" gap={1}>
        <Button key="conflict-anyway" onPress={later(act.startAnyway)}>▶ Start anyway</Button>
        <Button key="conflict-cancel" dimColor onPress={later(act.dismissConflict)}>Cancel</Button>
      </Box>
    </Box>
  )
}

export function globalActions(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, act, services, busy, project } = ctx
  if (busy) return <Text color={p.incoming}>{`◌ ${busy}`}</Text>
  const canStart = project.services.some(service => {
    const status = viewOf(ctx, service.id).status
    return status === 'stopped' || status === 'error'
  })
  const canStop = services.some(view => view.status === 'running' || view.status === 'starting' || view.status === 'stopping' || view.status === 'error')
  return (
    <Box flexDirection="row" gap={1}>
      {canStart ? <Button key="start-all" onPress={later(act.startAll)}>▶ Start All</Button> : null}
      {canStop ? <Button key="stop-all" onPress={later(act.stopAll)}>■ Stop All</Button> : null}
      <Button key="redetect" dimColor onPress={later(act.detect)}>↻ Re-detect</Button>
    </Box>
  )
}

export function serviceRow(ctx: Ctx, config: ServiceConfig) {
  const { Box, Text, Button } = ctx.ui
  const { p, act, inner, now } = ctx
  const view = viewOf(ctx, config.id)
  const color = statusColor(p, view.status)
  const id = config.id

  const port = view.port ?? (typeof config.port === 'number' ? config.port : undefined)
  const uptime = view.startedAt && (view.status === 'running' || view.status === 'starting') && now > 0 ? formatUptime(Math.max(0, now - view.startedAt)) : ''
  const meta = [port !== undefined ? `:${port}` : '', uptime].filter(Boolean).join('  ')
  const detail = view.status === 'running' && view.url ? view.url : config.command
  const detailColor = view.status === 'running' ? p.incoming : p.muted

  const isBusy = view.status === 'starting' || view.status === 'stopping'
  const buttons = [
    view.status === 'stopped' || view.status === 'error' ? <Button key={`start-${id}`} onPress={later(() => act.startService(id))}>▶ Start</Button> : null,
    view.status === 'running' || view.status === 'starting' || view.status === 'stopping' || view.status === 'error' ? <Button key={`stop-${id}`} onPress={later(() => act.stopService(id))}>■ Stop</Button> : null,
    view.status === 'running' ? <Button key={`restart-${id}`} onPress={later(() => act.restartService(id))}>↻ Restart</Button> : null,
    <Button key={`logs-${id}`} onPress={later(() => act.showLogs(id))}>≡ Logs</Button>,
    view.status === 'running' && view.url ? <Button key={`open-${id}`} onPress={later(() => act.openService(id))}>↗ Open</Button> : null,
    <Button key={`edit-${id}`} dimColor onPress={later(() => act.showEdit(id))}>✎ Edit</Button>,
  ]

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text wrap="truncate-end">
          <Text color={color}>▍ </Text>
          <Text bold>{config.name}</Text>
          <Text color={p.muted}>{` · ${config.tech}`}</Text>
        </Text>
        <Text color={color}>{`${STATUS_GLYPH[view.status]} ${STATUS_LABEL[view.status]}`}</Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={detailColor} wrap="truncate-end">{`  ${clip(detail, Math.max(10, inner - meta.length - 4))}`}</Text>
        <Text color={p.muted}>{meta}</Text>
      </Box>
      {view.message ? <Text color={view.status === 'error' ? p.deleted : p.modified} wrap="truncate-end">{`  ${view.message}`}</Text> : null}
      {isBusy && view.status === 'stopping' ? <Text color={p.modified}>  waiting for the process tree to exit…</Text> : null}
      <Box flexDirection="row" gap={1}>{buttons}</Box>
    </Box>
  )
}

export function emptyState(ctx: Ctx) {
  const { Box, Text, Button } = ctx.ui
  const { p, act, busy } = ctx
  return (
    <Box flexDirection="column" gap={1}>
      <Text color={p.muted}>No services configured for this project yet.</Text>
      {busy ? <Text color={p.incoming}>{`◌ ${busy}`}</Text> : <Button key="detect" onPress={later(act.detect)}>✦ Detect services</Button>}
    </Box>
  )
}

export function footer(ctx: Ctx) {
  const { Text } = ctx.ui
  return <Text color={ctx.p.muted}>{ctx.onExit === 'keep' ? '⟳ servers keep running when Claude Code closes' : '■ servers are stopped when the session ends (best effort)'}</Text>
}

// ── Revisión de lo detectado ─────────────────────────────────────────────────────────────────────

function candidateCard(ctx: Ctx, candidate: Candidate) {
  const { Box, Text, Button, Input } = ctx.ui
  const { p, act, inner } = ctx
  const id = candidate.id
  const where = [candidate.tech, candidate.cwd === '.' ? 'root' : candidate.cwd, typeof candidate.port === 'number' ? `:${candidate.port}` : ''].filter(Boolean).join(' · ')
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Button key={`include-${id}`} onPress={later(() => act.toggleCandidate(id))}>{candidate.isIncluded ? '☑' : '☐'}</Button>
        <Text wrap="truncate-end">
          <Text bold>{candidate.name}</Text>
          <Text color={p.muted}>{` · ${where}`}</Text>
        </Text>
      </Box>
      {candidate.scriptBody ? <Text color={p.muted} wrap="truncate-end">{`  script: ${clip(candidate.scriptBody, Math.max(10, inner - 12))}`}</Text> : null}
      <Input key={`command-${id}`} label="Command" value={candidate.command} submitLabel="Save" onSubmit={value => void act.setCandidateCommand(id, value)} />
      {candidate.alternatives.length > 0 ? (
        <Box flexDirection="row" gap={1}>
          <Text color={p.muted}>Use:</Text>
          {candidate.alternatives.map(alt => <Button key={`alt-${id}-${alt.label}`} dimColor onPress={later(() => act.setCandidateCommand(id, alt.command))}>{alt.label}</Button>)}
        </Box>
      ) : null}
    </Box>
  )
}

export function reviewView(ctx: Ctx, draft: Draft) {
  const { Box, Text, Button } = ctx.ui
  const { p, act, busy } = ctx
  if (!draft) return <Text color={p.muted}>Nothing to review.</Text>
  const included = draft.candidates.filter(candidate => candidate.isIncluded).length
  return (
    <Box flexDirection="column" gap={1}>
      <Text color={p.accent}>✦ REVIEW DETECTED SERVICES</Text>
      <Text color={p.muted}>Commands come from your project's own scripts. Nothing runs until you confirm and press Start.</Text>
      {draft.candidates.length === 0 ? <Text color={p.muted}>No service could be deduced from the manifests.</Text> : draft.candidates.map(candidate => candidateCard(ctx, candidate))}
      {draft.unresolved.length > 0 ? (
        <Box flexDirection="column">
          <Text color={p.modified} wrap="truncate-end">{`⚠ Not recognized: ${draft.unresolved.map(item => item.dir).join(', ')}`}</Text>
          {act.isAiEnabled ? <Button key="haiku" onPress={later(act.askHaiku)}>✦ Ask Haiku</Button> : null}
        </Box>
      ) : null}
      {busy ? (
        <Text color={p.incoming}>{`◌ ${busy}`}</Text>
      ) : (
        <Box flexDirection="row" gap={1}>
          <Button key="confirm" onPress={later(act.confirmDraft)}>{`✔ Confirm ${included} service${included === 1 ? '' : 's'}`}</Button>
          <Button key="cancel-review" dimColor onPress={later(act.cancelReview)}>Cancel</Button>
        </Box>
      )}
    </Box>
  )
}

// ── Edición ──────────────────────────────────────────────────────────────────────────────────────

export function editView(ctx: Ctx, config: ServiceConfig | undefined) {
  const { Box, Text, Button, Input } = ctx.ui
  const { p, act } = ctx
  if (!config) return <Text color={p.muted}>That service no longer exists.</Text>
  const id = config.id
  const port = config.port === null ? '0' : typeof config.port === 'number' ? String(config.port) : ''
  return (
    <Box flexDirection="column" gap={1}>
      <Text color={p.accent}>{`✎ EDIT ${config.name}`}</Text>
      <Input key="edit-name" label="Name" value={config.name} placeholder={config.id} submitLabel="Save" autoFocus onSubmit={value => void act.saveName(id, value)} />
      <Input key="edit-command" label="Command" value={config.command} placeholder="npm run dev" submitLabel="Save" onSubmit={value => void act.saveCommand(id, value)} />
      <Input key="edit-port" label="Port" value={port} placeholder="empty: auto · 0: none" submitLabel="Save" onSubmit={value => void act.savePort(id, value)} />
      <Text color={p.muted} wrap="truncate-end">{`Runs in ${config.cwd === '.' ? 'the project root' : config.cwd}. Saved for this project, outside the repository.`}</Text>
      <Button key="edit-back" onPress={later(act.backToServices)}>← Back</Button>
    </Box>
  )
}

// ── Logs ─────────────────────────────────────────────────────────────────────────────────────────

export function logsView(ctx: Ctx, logs: LogsView, config: ServiceConfig | undefined) {
  const { Box, Text, Button } = ctx.ui
  const { p, act } = ctx
  if (!logs) return <Text color={p.muted}>No log selected.</Text>
  const shown = (logs.onlyIssues ? logs.lines.filter(line => line.level !== 'info') : logs.lines).slice(-VISIBLE_LOG_LINES)
  const color = { error: p.deleted, warn: p.modified, info: p.text } as const
  const glyph = { error: '✖ ', warn: '⚠ ', info: '' } as const
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={p.accent}>{`≡ LOGS · ${config?.name ?? logs.id}`}</Text>
        <Box flexDirection="row" gap={1}>
          <Button key="logs-pause" onPress={later(act.togglePause)}>{logs.isPaused ? '▶ Follow' : '⏸ Pause'}</Button>
          <Button key="logs-issues" onPress={later(act.toggleIssues)}>{logs.onlyIssues ? '◉ Issues only' : '○ Issues only'}</Button>
          <Button key="logs-back" onPress={later(act.backToServices)}>← Back</Button>
        </Box>
      </Box>
      {logs.note && shown.length === 0 ? <Text color={p.muted}>{logs.note}</Text> : null}
      <Box flexDirection="column">
        {shown.map(line => <Text color={color[line.level]} wrap="truncate-end">{`${glyph[line.level]}${line.text}`}</Text>)}
      </Box>
      {logs.isPaused ? <Text color={p.modified}>⏸ paused: new output is not shown</Text> : null}
    </Box>
  )
}
