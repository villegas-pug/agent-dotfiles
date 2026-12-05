// Modo compacto: una fila sobre el prompt con rama, contadores, sync y estado de monitoreo.
import type { EngineInterface } from 'claude-code'
import type { Actions } from '../actions'
import { ACTION_LABELS, evaluate } from '../domain/recommend'
import { countKinds } from '../git/parse'
import { selectedFiles } from '../git/operations'
import { getSnapshot, getSync, getToggled } from '../state'
import { clip } from '../util'
import type { Palette } from './palette'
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

export async function renderBand($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions) {
  const snap = await getSnapshot($)
  if (!snap) return null
  const { Box, Text, Button } = ui
  const sync = await getSync($)
  const toggled = await getToggled($)
  const counts = countKinds(snap.files)
  const plan = evaluate(snap, selectedFiles(snap, toggled).length)

  const status = sync.phase === 'fetching'
    ? { text: '◌ fetching', color: p.incoming }
    : sync.phase === 'offline'
      ? { text: '⚠ offline', color: p.modified }
      : sync.phase === 'auth'
        ? { text: '✖ auth', color: p.deleted }
        : counts.conflicts > 0 || snap.inProgress
          ? { text: '✖ conflict', color: p.deleted }
          : { text: '● watching', color: p.added }

  const branch = snap.isDetached ? '(detached)' : snap.branch ?? '?'
  const segments: Segment[] = [
    { text: '◆ GitFlow  ', color: p.accent, bold: true, priority: 0 },
    { text: `⎇ ${clip(branch, 24)}  `, color: snap.isDetached ? p.modified : p.accent, priority: 1 },
    { text: `+${counts.added} `, color: counts.added ? p.added : p.muted, priority: 2 },
    { text: `~${counts.modified} `, color: counts.modified ? p.modified : p.muted, priority: 2 },
    { text: `-${counts.deleted}  `, color: counts.deleted ? p.deleted : p.muted, priority: 2 },
    { text: `↓${snap.behind} `, color: snap.behind ? p.incoming : p.muted, priority: 3 },
    { text: `↑${snap.ahead}  `, color: snap.ahead ? p.outgoing : p.muted, priority: 3 },
    { text: `${status.text}  `, color: status.color, priority: 4 },
    ...(plan.recommended
      ? [{ text: `· ${ACTION_LABELS[plan.recommended].label.replace(/^[↓↑] /, '')} recommended  `, color: p.muted, priority: 5 }]
      : []),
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
        await act.afterOpen(await $.ui.open({ id: 'gitflow', title: 'GitFlow', focus: true }))
      }}>⤢</Button>
    </Box>
  )
}
