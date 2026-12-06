// Layout adaptativo y ventana de lista: números puros, sin motor. Cubre 1, 5, 11, 20 y 50 agentes y varias dimensiones.
import { expect, test } from 'claude-code/testing'
import { budget, FIXED_ROWS, listCols, MIN_LIST_ROWS, pickLayout } from '../hooks/ui/layout'
import { windowOf } from '../hooks/ui/window'

test('layout: el tier se elige solo con las dimensiones reales', () => {
  expect(pickLayout({ cols: 52, rows: 30 })).toBe('compact')
  expect(pickLayout({ cols: 120, rows: 13 })).toBe('compact')
  expect(pickLayout({ cols: 60, rows: 14 })).toBe('standard')
  expect(pickLayout({ cols: 99, rows: 40 })).toBe('standard')
  expect(pickLayout({ cols: 100, rows: 14 })).toBe('expanded')
  expect(pickLayout({ cols: 200, rows: 50 })).toBe('expanded')
})

test('layout: filas de lista = filas del cuerpo menos las fijas del tier', () => {
  expect(budget('standard', 24, { isDetailOpen: false }).listRows).toBe(24 - FIXED_ROWS.standard)
  expect(budget('standard', 32, { isDetailOpen: false }).listRows).toBe(24)
  expect(budget('compact', 14, { isDetailOpen: false }).listRows).toBe(14 - FIXED_ROWS.compact)
  expect(budget('expanded', 30, { isDetailOpen: false }).listRows).toBe(30 - FIXED_ROWS.expanded)
})

test('layout: los 11 agentes del escenario caben desde 19 filas en standard y 16 en compact', () => {
  expect(budget('standard', 19, { isDetailOpen: false }).listRows).toBeGreaterThanOrEqual(11)
  expect(budget('compact', 16, { isDetailOpen: false }).listRows).toBeGreaterThanOrEqual(11)
})

test('layout: el detalle abierto toma filas pero la lista conserva el mínimo', () => {
  for (const rows of [14, 20, 24, 32, 60]) {
    const open = budget('standard', rows, { isDetailOpen: true })
    expect(open.listRows).toBeGreaterThanOrEqual(MIN_LIST_ROWS)
    expect(open.detailRows).toBeGreaterThanOrEqual(0)
  }
  expect(budget('standard', 40, { isDetailOpen: true }).detailRows).toBe(22)
})

test('layout: confirmación o borrador abiertos reducen la lista sin bajar del mínimo', () => {
  expect(budget('standard', 24, { isDetailOpen: false, dockExtra: 5 }).listRows).toBe(11)
  expect(budget('standard', 10, { isDetailOpen: false, dockExtra: 5 }).listRows).toBe(MIN_LIST_ROWS)
})

test('layout: en expanded la lista ocupa el 44 % (mínimo 44 columnas)', () => {
  expect(listCols('standard', 80)).toBe(80)
  expect(listCols('expanded', 140)).toBe(61)
  expect(listCols('expanded', 100)).toBe(44)
})

test('ventana: cabe todo o se recorta con la selección siempre visible', () => {
  for (const total of [1, 5, 11, 20, 50]) {
    for (const visible of [3, 8, 16, 24]) {
      for (const anchor of [0, Math.floor(total / 2), total - 1]) {
        const win = windowOf(total, visible, anchor, 0)
        expect(win.end - win.start).toBe(Math.min(total, visible))
        expect(win.above + (win.end - win.start) + win.below).toBe(total)
        expect(anchor >= win.start && anchor < win.end).toBe(true)
      }
    }
  }
})

test('ventana: bajar fila a fila no salta; subir tampoco', () => {
  let offset = 0
  const starts: number[] = []
  for (let anchor = 0; anchor < 20; anchor++) {
    offset = windowOf(20, 5, anchor, offset).start
    starts.push(offset)
  }
  expect(starts.slice(0, 5)).toEqual([0, 0, 0, 0, 0])
  expect(starts[19]).toBe(15)
  for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeLessThanOrEqual(1)
  // Subir desde el final: la ventana no se mueve hasta que la selección toca su borde superior.
  expect(windowOf(20, 5, 17, 15).start).toBe(15)
  expect(windowOf(20, 5, 14, 15).start).toBe(14)
})

test('ventana: una lista que se acorta tras un refresco se acota al rango válido', () => {
  const win = windowOf(8, 5, 6, 40)
  expect(win.start).toBe(3)
  expect(win.below).toBe(0)
})
