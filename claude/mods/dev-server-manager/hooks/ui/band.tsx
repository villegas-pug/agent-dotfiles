// Modo compacto: una fila sobre el prompt con el estado de cada servicio y un botón para abrir el panel.
import type { EngineInterface } from 'claude-code'
import type { ServiceConfig, ServiceView } from '../../types'
import type { Actions } from '../actions'
import { PANE_ID } from '../runtime'
import { getProject, getServices } from '../state'
import { clip } from '../util'
import { statusColor, STATUS_GLYPH, type Palette } from './palette'
import type { Ui } from './sections'

type Segment = { text: string; color: string; bold?: boolean; priority: number }

/** Elige los segmentos que caben, por prioridad, conservando el orden visual. */
export function fitSegments(segments: readonly Segment[], width: number): Segment[] {
  const byPriority = [...segments].sort((a, b) => a.priority - b.priority)
  const kept = new Set<Segment>()
  let used = 0
  for (const segment of byPriority) {
    if (used + segment.text.length > width) continue
    kept.add(segment)
    used += segment.text.length
  }
  return segments.filter(segment => kept.has(segment))
}

function serviceSegment(p: Palette, config: ServiceConfig, view: ServiceView | undefined, priority: number): Segment {
  const status = view?.status ?? 'stopped'
  const port = view?.port ?? (typeof config.port === 'number' ? config.port : undefined)
  const text = `${STATUS_GLYPH[status]} ${clip(config.name, 14)}${status === 'running' && port ? ` :${port}` : ''}  `
  return { text, color: statusColor(p, status), priority }
}

export async function renderBand($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions) {
  const project = await getProject($)
  // Sin servicios confirmados ni detectados no se ocupa una fila del prompt.
  if (!project || (project.services.length === 0 && project.detected === 0)) return null
  const { Box, Text, Button } = ui
  const views = await getServices($)
  const header: Segment = { text: '◆ DevSrv  ', color: p.accent, bold: true, priority: 0 }
  const segments: Segment[] = project.services.length === 0
    ? [header, { text: `${project.detected} server${project.detected === 1 ? '' : 's'} detected · press d to set up  `, color: p.muted, priority: 1 }]
    : [
        header,
        ...project.services.map((config, index) => serviceSegment(p, config, views.find(view => view.id === config.id), 1 + index)),
        ...(project.staleReason ? [{ text: '⚠ config changed  ', color: p.modified, priority: 1 + project.services.length }] : []),
      ]
  // 7 columnas para el botón «[ ⤢ ]».
  const visible = fitSegments(segments, Math.max(10, bodyColumns - 7))
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Text wrap="truncate-end">
        {visible.map(segment => <Text color={segment.color} bold={segment.bold}>{segment.text}</Text>)}
      </Text>
      <Button key="expand" hotkey="d" onPress={async () => {
        // $.ui.open con el $ de este dibujo: el motor atribuye la apertura al clic del usuario.
        await act.afterOpen(await $.ui.open({ id: PANE_ID, title: 'Dev Servers', focus: true }))
      }}>⤢</Button>
    </Box>
  )
}
