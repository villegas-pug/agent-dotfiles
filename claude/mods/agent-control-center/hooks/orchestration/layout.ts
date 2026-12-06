// Reparto de paneles (puro): qué panel propio dividir y en qué dirección. Port de plan.rs.
import { type Layout, MAX_AGENTS } from './model'

export type Cell = [number, number]
export type Split = { pane: string; direction: 'right' | 'down'; left: Cell; right: Cell }

/** Elige la división con más área y proporción más cercana a una terminal (ancho ≈ 3 × alto). */
export function layoutSplit(rects: Map<string, Cell>, isCompact: boolean): Split | null {
  const [wmin, hmin] = isCompact ? [24, 7] : [55, 13]
  let best: { area: number; balance: number; split: Split } | null = null
  for (const [pane, [width, height]] of rects) {
    const options: [Split['direction'], Cell, Cell][] = [
      ['right', [Math.floor(Math.max(0, width - 1) / 2), height], [Math.floor(width / 2), height]],
      ['down', [width, Math.floor(Math.max(0, height - 1) / 2)], [width, Math.floor(height / 2)]],
    ]
    for (const [direction, left, right] of options) {
      if (![left, right].every(([w, h]) => w >= wmin && h >= hmin)) continue
      const area = width * height
      const balance = -Math.abs(left[0] / left[1] - 3)
      const candidate = { area, balance, split: { pane, direction, left, right } }
      // Mismo orden que max() sobre tuplas: área, equilibrio, panel y dirección.
      const isBetter = !best
        || area > best.area
        || (area === best.area && (balance > best.balance
          || (balance === best.balance && (pane > best.split.pane || (pane === best.split.pane && direction > best.split.direction)))))
      if (isBetter) best = candidate
    }
  }
  return best?.split ?? null
}

/** Tamaños de los paneles propios en el layout de Herdr. */
export function ownedRects(layout: Layout, owned: ReadonlySet<string>): Map<string, Cell> {
  const rects = new Map<string, Cell>()
  for (const pane of layout.panes ?? []) {
    const id = pane.pane_id
    if (id && owned.has(id)) rects.set(id, [pane.rect?.width ?? 0, pane.rect?.height ?? 0])
  }
  return rects
}

/** Cuántos agentes caben dividiendo el panel de origen. */
export function capacity(layout: Layout, caller: string, isCompact: boolean): number {
  const rects = ownedRects(layout, new Set([caller]))
  for (let index = 0; index < MAX_AGENTS; index++) {
    const split = layoutSplit(rects, isCompact)
    if (!split) return index
    rects.set(split.pane, split.left)
    rects.set(`virtual-${index}`, split.right)
  }
  return MAX_AGENTS
}
