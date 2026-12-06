// Barra de acciones: la acción primaria según el estado, unas pocas rápidas y el resto en `Actions ▾`.
// El menú es una fila inline (el motor no tiene popovers ni clic derecho en terminal). Los botones solo
// navegan, leen o piden confirmación: ninguno aprueba nada por su cuenta.
import { later, type Ctx, type Tree } from './sections'
import type { LayoutTier } from './layout'

export type Tone = 'primary' | 'normal' | 'ok' | 'warn' | 'danger'

export type ActionItem = {
  /** Clave del botón (única en el panel; se conservan las existentes). */
  key: string
  label: string
  hotkey?: string
  tone?: Tone
  run: () => Promise<unknown>
}

export type ActionSet = {
  primary: ActionItem | null
  /** Acciones frecuentes: se muestran según el ancho; las que no caben pasan al menú. */
  quick: ActionItem[]
  /** Acciones secundarias: solo en el menú. */
  menu: ActionItem[]
}

/** Cuántas acciones rápidas caben a cada tier (además de la primaria y el menú). */
const QUICK: Record<LayoutTier, number> = { compact: 0, standard: 2, expanded: 3 }

/** Filas extra que ocupa el menú abierto (la lista cede estas filas). */
export const MENU_ROWS = 2

function toneColor(ctx: Ctx, tone: Tone): string {
  const { p } = ctx
  switch (tone) {
    case 'ok': return p.added
    case 'warn': return p.modified
    case 'danger': return p.deleted
    default: return p.incoming
  }
}

function button(ctx: Ctx, item: ActionItem, isPrimary: boolean): Tree {
  const { Text, Button } = ctx.ui
  return (
    <Button key={item.key} hotkey={item.hotkey} variant={isPrimary ? 'primary' : 'secondary'} onPress={later(item.run)}>
      <Text color={toneColor(ctx, item.tone ?? 'normal')} bold={isPrimary}>{item.label}</Text>
    </Button>
  )
}

/** Todas las acciones que acaban en el menú de un conjunto, para el tier actual. */
export function menuItems(ctx: Ctx, set: ActionSet): ActionItem[] {
  return [...set.quick.slice(QUICK[ctx.tier]), ...set.menu]
}

export function actionBar(ctx: Ctx, owner: string, set: ActionSet): Tree {
  const { Box, Button } = ctx.ui
  const { pui, fx } = ctx
  const shown = set.quick.slice(0, QUICK[ctx.tier])
  const inMenu = menuItems(ctx, set)
  const isOpen = pui.menu === owner
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" columnGap={1}>
        {set.primary ? button(ctx, set.primary, true) : null}
        {shown.map(item => button(ctx, item, false))}
        {inMenu.length > 0
          ? <Button key={`menu:${owner}`} hotkey="w" dimColor onPress={later(() => fx.ui.toggleMenu(owner))}>{isOpen ? 'Actions ▴' : 'Actions ▾'}</Button>
          : null}
      </Box>
      {isOpen
        ? <Box flexDirection="row" flexWrap="wrap" columnGap={1}>{inMenu.map(item => button(ctx, item, false))}</Box>
        : null}
    </Box>
  )
}

/** Acciones del panel (Refresh, información, modo banda): en compact no hay pie, así que viven en el menú. */
export function panelItems(ctx: Ctx): ActionItem[] {
  const { act, fx } = ctx
  return [
    { key: 'refresh', label: '↻ Refresh', hotkey: 'r', tone: 'normal', run: act.refresh },
    { key: 'info', label: 'ⓘ Info', hotkey: 'h', tone: 'normal', run: fx.ui.toggleInfo },
    { key: 'compact', label: '⤡ Compact band', hotkey: 'g', tone: 'normal', run: act.closePane },
  ]
}
