// Ventana de lista: qué filas se dibujan y cuántas quedan fuera. Puro (sin $).
// La lista se ventanea a mano porque el motor solo admite un `overflowY="scroll"` por árbol.
// La rueda y el teclado mueven la selección; la ventana la sigue con el mínimo desplazamiento (sin saltos).

export type Windowed = {
  /** Primer índice dibujado. */
  start: number
  /** Índice siguiente al último dibujado. */
  end: number
  /** Elementos ocultos antes de la ventana. */
  above: number
  /** Elementos ocultos después de la ventana. */
  below: number
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/**
 * `anchor` = índice seleccionado (-1 si no hay); `current` = primera fila de la ventana anterior.
 * Mueve la ventana lo mínimo para que `anchor` quede visible y la acota al rango válido.
 */
export function windowOf(total: number, visible: number, anchor: number, current: number): Windowed {
  const size = Math.max(1, Math.floor(visible))
  if (total <= size) return { start: 0, end: total, above: 0, below: 0 }
  const last = total - size
  let first = clamp(Math.floor(current), 0, last)
  if (anchor >= 0) {
    if (anchor < first) first = anchor
    else if (anchor >= first + size) first = anchor - size + 1
  }
  first = clamp(first, 0, last)
  return { start: first, end: first + size, above: first, below: total - first - size }
}
