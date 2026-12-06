// Modo compacto: una fila sobre el prompt con contadores y botón para expandir (patrón de gitflow).
import type { EngineInterface } from 'claude-code'
import type { Actions } from '../actions'
import { PANE_ID } from '../runtime'
import { getSnapshot } from '../state'
import type { Palette } from './palette'
import type { Ui } from './sections'

export type Segment = { text: string; color: string; bold?: boolean; priority: number }

/** Elige los segmentos que caben, por prioridad, conservando el orden visual (copiado de gitflow). */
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

export async function renderBand($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions) {
  const snap = await getSnapshot($)
  if (!snap || (snap.counters.total === 0 && !snap.error)) return null
  const { Box, Text, Button } = ui
  const c = snap.counters
  const segments: Segment[] = [
    { text: '◆ ACC  ', color: p.accent, bold: true, priority: 0 },
    ...(snap.error
      ? [{ text: '⚠ Herdr offline  ', color: p.modified, priority: 1 }]
      : [
          { text: `${c.total} agents  `, color: p.text, priority: 1 },
          { text: `● ${c.active} working  `, color: c.active ? p.added : p.muted, priority: 3 },
          { text: `■ ${c.pending} blocked  `, color: c.pending ? p.modified : p.muted, priority: 2 },
          { text: `◆ ${c.done} done  `, color: c.done ? p.incoming : p.muted, priority: 5 },
        ]),
    ...(c.inbox > 0 ? [{ text: `· Inbox ${c.inbox}  `, color: p.modified, bold: true, priority: 1 }] : []),
    ...(c.plans > 0 ? [{ text: `· Plans ${c.plans}  `, color: p.accent, priority: 4 }] : []),
  ]
  // 7 columnas para el botón «[ ⤢ ]».
  const visible = fitSegments(segments, Math.max(10, bodyColumns - 7))

  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Text wrap="truncate-end">
        {visible.map(segment => <Text color={segment.color} bold={segment.bold}>{segment.text}</Text>)}
      </Text>
      <Button key="expand" hotkey="g" onPress={async () => {
        // $.ui.open con el $ de este dibujo: el motor atribuye la apertura al clic del usuario.
        await act.afterOpen(await $.ui.open({ id: PANE_ID, title: 'Agent Control Center', focus: true }))
      }}>⤢</Button>
    </Box>
  )
}
