// Andamiaje común de las pestañas con lista (Agents, Inbox, Plans, Results, Activity): barra de filtros,
// cabecera de columnas, lista ventaneada, dock con resumen + acciones y detalle bajo demanda.
// Tres disposiciones automáticas (layout.ts): compact y standard apilan; expanded pone el detalle a la derecha.
import type { Tab } from '../../types'
import { isDetailOpen } from '../features/pane-ui'
import { actionBar, MENU_ROWS, panelItems, type ActionSet } from './action-bar'
import { bottomArea, dockExtraRows, noticeButton, viewerFrame } from './chrome'
import { budget, listCols } from './layout'
import { pickSelected } from './model'
import { divider, later, type Ctx, type Tree } from './sections'
import { windowOf, type Windowed } from './window'

export type ListSpec<T> = {
  tab: Tab
  /** Elementos ya filtrados y ordenados. */
  items: readonly T[]
  /** Cuántos existen sin filtrar (para «n of m»). */
  total: number
  keyOf: (item: T) => string
  /** Cabecera de columnas (standard y expanded); null = sin cabecera. */
  head: ((ctx: Ctx, width: number) => string) | null
  /** Barra de filtros propia de la pestaña (una fila). */
  toolbar: Tree
  row: (ctx: Ctx, item: T, isSelected: boolean, width: number) => Tree
  /** Resumen de una línea del elemento seleccionado (dock). */
  strip: (ctx: Ctx, item: T) => Tree
  actions: (ctx: Ctx, item: T) => ActionSet
  /** Contenido del detalle (filas sueltas; se pliegan por secciones). */
  detail: (ctx: Ctx, item: T, width: number) => Tree[]
  /** Visor ampliado a pantalla completa; null si la pestaña no lo necesita. */
  viewer: ((ctx: Ctx, item: T) => { title: string; body: Tree }) | null
  /** Texto cuando no hay elementos que mostrar. */
  empty: string
  /** Selección inicial: el primer elemento que cumpla esto (por defecto, el primero). */
  isPreferred?: (item: T) => boolean
  /** Si el elemento tiene detalle y visor (un encabezado de grupo no); por defecto sí. */
  hasDetail?: (item: T) => boolean
}

function listNav(ctx: Ctx, win: Windowed, shown: number, total: number): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, fx } = ctx
  return (
    <Box flexDirection="row" columnGap={1}>
      {win.above > 0 ? <Button key="list-up" hotkey="[" dimColor onPress={later(() => fx.ui.moveSelection(-fx.ui.page()))}>{`▲${win.above}`}</Button> : null}
      <Text color={p.muted}>{`${shown} of ${total}`}</Text>
      {win.below > 0 ? <Button key="list-down" hotkey="]" dimColor onPress={later(() => fx.ui.moveSelection(fx.ui.page()))}>{`▼${win.below}`}</Button> : null}
    </Box>
  )
}

/** Resumen + botones de detalle y visor; en compact, el aviso ocupa esta fila si lo hay. */
function stripRow<T>(ctx: Ctx, spec: ListSpec<T>, item: T, isOpen: boolean, canToggle: boolean): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, tier, fx } = ctx
  const hasDetail = spec.hasDetail?.(item) ?? true
  const notice = tier === 'compact' ? noticeButton(ctx) : null
  return (
    <Box flexDirection="row" justifyContent="space-between">
      {notice ?? <Text wrap="truncate-end">{spec.strip(ctx, item)}</Text>}
      <Box flexDirection="row" columnGap={1}>
        {spec.viewer && hasDetail ? <Button key="zoom" hotkey="z" dimColor onPress={later(() => fx.ui.zoom(spec.tab))}>⤢</Button> : null}
        {canToggle && hasDetail ? <Button key="detail-toggle" hotkey="t" dimColor onPress={later(() => fx.ui.toggleDetail(spec.tab))}>{isOpen ? '▾ Details' : '▸ Details'}</Button> : null}
      </Box>
    </Box>
  )
}

export function listDetail<T>(ctx: Ctx, spec: ListSpec<T>): Tree {
  const { Box, Text } = ctx.ui
  const { p, vm, pui, tier, cols, rows, viewport, fx } = ctx
  const bottom = bottomArea(ctx)
  const selected = pickSelected(spec.items, spec.keyOf, vm.selected[spec.tab], spec.isPreferred)

  if (!selected) {
    return (
      <Box flexDirection="column">
        {spec.toolbar}
        <Text color={p.muted} wrap="wrap">{spec.empty}</Text>
        {bottom}
      </Box>
    )
  }

  // Visor ampliado: ocupa todo el cuerpo; el único `overflowY` del árbol vive dentro.
  if (pui.zoom === spec.tab && spec.viewer && (spec.hasDetail?.(selected) ?? true)) {
    const view = spec.viewer(ctx, selected)
    return <Box flexDirection="column">{viewerFrame(ctx, view.title, () => fx.ui.zoom(null), view.body)}{bottom}</Box>
  }

  const selectedKey = spec.keyOf(selected)
  const owner = `${spec.tab}:${selectedKey}`
  const isExpanded = tier === 'expanded'
  const isOpen = (spec.hasDetail?.(selected) ?? true) && (isExpanded || isDetailOpen(pui, spec.tab))
  const menuExtra = !isExpanded && pui.menu === owner ? MENU_ROWS : 0
  const { listRows } = budget(tier, rows, { isDetailOpen: isOpen, dockExtra: isExpanded ? 0 : dockExtraRows(ctx) + menuExtra })
  viewport.listRows = listRows

  const anchor = spec.items.findIndex(item => spec.keyOf(item) === selectedKey)
  const win = windowOf(spec.items.length, listRows, anchor, pui.offset[spec.tab] ?? 0)
  const listWidth = listCols(tier, cols)
  const nav = listNav(ctx, win, win.end - win.start, spec.total)
  const own = spec.actions(ctx, selected)
  // En compact no hay pie: Refresh, información y modo banda viven en el menú.
  const actions: ActionSet = tier === 'compact' ? { ...own, menu: [...own.menu, ...panelItems(ctx)] } : own
  const head = spec.head && tier !== 'compact' ? spec.head(ctx, listWidth) : null

  const toolbar = tier === 'compact'
    ? <Box flexDirection="row" justifyContent="space-between">{spec.toolbar}{nav}</Box>
    : spec.toolbar
  const colhead = head === null
    ? null
    : (
        <Box flexDirection="row" justifyContent="space-between">
          <Text color={p.muted} wrap="truncate-end">{head}</Text>
          {nav}
        </Box>
      )
  const list = (
    <Box flexDirection="column" width={isExpanded ? listWidth : undefined}>
      {colhead}
      {spec.items.slice(win.start, win.end).map(item => spec.row(ctx, item, spec.keyOf(item) === selectedKey, listWidth))}
    </Box>
  )

  if (isExpanded) {
    const detailWidth = Math.max(20, cols - listWidth - 2)
    return (
      <Box flexDirection="column">
        {toolbar}
        <Box flexDirection="row" columnGap={2}>
          {list}
          <Box flexDirection="column" flexGrow={1}>
            {stripRow(ctx, spec, selected, true, false)}
            <Box flexDirection="column">{spec.detail(ctx, selected, detailWidth)}</Box>
            {bottom ?? actionBar(ctx, owner, actions)}
          </Box>
        </Box>
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      {toolbar}
      {list}
      {tier === 'standard' ? divider(ctx) : null}
      {isOpen ? <Box flexDirection="column">{spec.detail(ctx, selected, cols)}</Box> : null}
      {bottom ?? (
        <Box flexDirection="column">
          {stripRow(ctx, spec, selected, isOpen, true)}
          {actionBar(ctx, owner, actions)}
        </Box>
      )}
    </Box>
  )
}
