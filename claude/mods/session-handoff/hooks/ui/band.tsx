// Modo compacto: una fila sobre el prompt con el resumen de handoffs y el aviso de contexto.
// Convive con la banda de GitFlow: el motor pide una fila por plugin y las apila.
import type { EngineInterface } from 'claude-code'
import type { HandoffRow } from '../../types'
import type { Actions } from '../actions'
import { PANE_ID } from '../runtime'
import { getCurrent, getIsContextHigh, getRows } from '../state'
import { clip, formatAge } from '../util'
import type { Palette } from './palette'
import type { Ui } from './sections'

export type Segment = { text: string; color: string; bold?: boolean; priority: number }

export type BandInput = {
  rows: readonly HandoffRow[]
  current: { branch: string | null; head: string | null } | null
  isContextHigh: boolean
  now: number
}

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

/** Segmentos de la banda: función pura de los datos ya cargados (sin git, sin disco). */
export function bandSegments(input: BandInput, p: Palette): Segment[] {
  const saved = input.rows.filter(row => row.status !== 'checkpoint')
  const checkpoint = input.rows.find(row => row.status === 'checkpoint')
  // La lista llega ordenada por actualización (más reciente primero).
  const last = saved[0]

  const segments: Segment[] = [{ text: '◆ Handoff  ', color: p.accent, bold: true, priority: 0 }]
  if (input.isContextHigh) segments.push({ text: '⚠ save soon  ', color: p.modified, priority: 1 })
  segments.push(
    saved.length > 0
      ? { text: `● ${saved.length} saved  `, color: p.text, priority: 1 }
      : { text: 'no handoffs yet  ', color: p.muted, priority: 1 },
  )
  if (last) {
    segments.push({ text: `last: ${clip(last.name, 24)} ${formatAge(last.updatedAt, input.now)}  `, color: p.muted, priority: 2 })
    if (input.current && last.head) {
      segments.push(
        last.head === input.current.head
          ? { text: '✓ same HEAD  ', color: p.added, priority: 3 }
          : { text: '↻ HEAD differs  ', color: p.modified, priority: 3 },
      )
    }
  }
  if (checkpoint) segments.push({ text: `◌ auto ${formatAge(checkpoint.updatedAt, input.now)}  `, color: p.muted, priority: 4 })
  return segments
}

export async function renderBand($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions) {
  const { Box, Text, Button } = ui
  const segments = bandSegments(
    {
      rows: await getRows($),
      current: await getCurrent($),
      isContextHigh: await getIsContextHigh($),
      now: await $.clock.now(),
    },
    p,
  )
  // 7 columnas para el botón «[ ⤢ ]».
  const visible = fitSegments(segments, Math.max(10, bodyColumns - 7))

  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Text wrap="truncate-end">
        {visible.map(segment => <Text color={segment.color} bold={segment.bold}>{segment.text}</Text>)}
      </Text>
      <Button key="expand" hotkey="h" onPress={async () => {
        // $.ui.open con el $ de este dibujo: el motor atribuye la apertura al clic del usuario.
        await act.afterOpen(await $.ui.open({ id: PANE_ID, title: 'Session Handoff', focus: true }))
      }}>⤢</Button>
    </Box>
  )
}
