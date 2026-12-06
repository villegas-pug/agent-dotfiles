// Layout adaptativo del panel: elige el tier según el tamaño real del cuerpo y reparte las filas.
// Puro (sin $): se prueba con números.

export type LayoutTier = 'compact' | 'standard' | 'expanded'

export type Dims = { cols: number; rows: number }

/** Filas que consumen cabecera, pestañas, barra de filtros y dock (sin contar la lista). */
export const FIXED_ROWS: Record<LayoutTier, number> = { compact: 5, standard: 8, expanded: 5 }

/** Mínimo de filas de lista aunque haya detalle, confirmación o borrador abiertos. */
export const MIN_LIST_ROWS = 3

/** Ancho útil mínimo de la lista en Expanded (el detalle ocupa el resto). */
export const MIN_LIST_COLS = 44

/** Filas extra que ocupan la confirmación o el borrador en el dock (la lista cede estas filas). */
export const DOCK_EXTRA = { none: 0, confirm: 2, draft: 5 } as const

/** Tier automático por dimensiones reales: nunca depende de un selector manual. */
export function pickLayout({ cols, rows }: Dims): LayoutTier {
  if (cols < 60 || rows < 14) return 'compact'
  if (cols >= 100) return 'expanded'
  return 'standard'
}

export type Budget = {
  /** Filas disponibles para la lista (mínimo MIN_LIST_ROWS). */
  listRows: number
  /** Filas del detalle desplegado: debajo de la lista (compact/standard) o junto a ella (expanded). */
  detailRows: number
}

/**
 * Reparte las filas del cuerpo. `rows` es `scroll.bodyRows`.
 * En compact/standard el detalle abierto toma hasta max(8, 55 %) de las filas, dejando ≥ MIN_LIST_ROWS a la lista.
 */
export function budget(tier: LayoutTier, rows: number, opts: { isDetailOpen: boolean; dockExtra?: number }): Budget {
  const total = Math.max(1, Math.floor(rows))
  const free = total - FIXED_ROWS[tier] - (opts.dockExtra ?? 0)
  if (tier === 'expanded') {
    const side = Math.max(MIN_LIST_ROWS, free)
    return { listRows: side, detailRows: side }
  }
  if (!opts.isDetailOpen) return { listRows: Math.max(MIN_LIST_ROWS, free), detailRows: 0 }
  const wanted = Math.max(8, Math.floor(total * 0.55))
  const detailRows = Math.max(0, Math.min(wanted, free - MIN_LIST_ROWS))
  return { listRows: Math.max(MIN_LIST_ROWS, free - detailRows), detailRows }
}

/** Ancho de la lista en Expanded: 44 % del ancho útil, con mínimo MIN_LIST_COLS. */
export function listCols(tier: LayoutTier, cols: number): number {
  if (tier !== 'expanded') return cols
  return Math.max(MIN_LIST_COLS, Math.floor(cols * 0.44))
}
