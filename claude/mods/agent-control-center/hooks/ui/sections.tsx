// Primitivas comunes del panel (mismo estilo que claude/mods/gitflow/hooks/ui/sections.tsx):
// funciones puras de (elementos, paleta, view-model) → árbol. La composición vive en chrome, list-detail y las vistas.
import type { Elements, RenderChildren, RenderSurface } from 'claude-code'
import type { PaneUi } from '../../types'
import type { Actions } from '../actions'
import type { Features } from '../features'
import type { Viewport } from '../features/pane-ui'
import type { LayoutTier } from './layout'
import type { ViewModel } from './model'
import { toneColor, type Palette } from './palette'

/** Cualquier cosa dibujable: un elemento JSX, una lista, null. */
export type Tree = RenderChildren

export type Ui = Pick<Elements[RenderSurface], 'Box' | 'Text' | 'Button' | 'Input' | 'Code' | 'Progress' | 'Markdown'>

export type Ctx = {
  ui: Ui
  p: Palette
  vm: ViewModel
  act: Actions
  fx: Features
  /** Estado solo de interfaz (filtros, divulgación, menús). */
  pui: PaneUi
  /** Columnas y filas del cuerpo del panel, tal como las da el motor. */
  cols: number
  rows: number
  tier: LayoutTier
  viewport: Viewport
  version: string
}

/** Ejecuta trabajo largo sin bloquear el press (el motor mide el presupuesto del handler). */
export const later = (work: () => Promise<unknown>) => () => {
  void work().catch(() => undefined)
}

export function divider({ ui, p, cols }: Ctx) {
  const { Text } = ui
  return <Text color={p.border}>{'─'.repeat(Math.max(1, cols))}</Text>
}

export function label(ctx: Ctx, text: string) {
  const { Text } = ctx.ui
  return <Text color={ctx.p.muted}>{text}</Text>
}

export function banner(ctx: Ctx, tone: 'info' | 'success' | 'warning' | 'error', text: string) {
  const { Box, Text } = ctx.ui
  const color = toneColor(ctx.p, tone)
  const glyph = tone === 'info' ? 'i' : tone === 'success' ? '✔' : tone === 'warning' ? '⚠' : '✖'
  return (
    <Box backgroundColor={ctx.p.surface} flexDirection="row">
      <Text color={color}>{'▍'}</Text>
      <Text color={color}>{`${glyph} `}</Text>
      <Text color={ctx.p.text} wrap="wrap">{text}</Text>
    </Box>
  )
}

export function plainLine(ctx: Ctx, name: string, value: string, width = 12) {
  const { Text } = ctx.ui
  return (
    <Text wrap="truncate-end">
      <Text color={ctx.p.muted}>{name.padEnd(width)}</Text>
      <Text color={ctx.p.text}>{value}</Text>
    </Text>
  )
}
