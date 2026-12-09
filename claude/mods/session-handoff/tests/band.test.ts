// Pruebas de la banda compacta: segmentos puros, sin motor ni disco.
import { expect, test } from 'claude-code/testing'
import type { HandoffRow } from '../types'
import { bandSegments, fitSegments, type BandInput } from '../hooks/ui/band'
import { paletteFor } from '../hooks/ui/palette'

const p = paletteFor('dark')
const HOUR = 3_600_000

const row = (over: Partial<HandoffRow>): HandoffRow => ({
  id: 'auth-refactor', name: 'auth-refactor', status: 'ready', updatedAt: 0, branch: 'main', head: 'aaa', sessionId: 's1', ...over,
})
const input = (over: Partial<BandInput> = {}): BandInput => ({
  rows: [], current: { branch: 'main', head: 'aaa' }, isContextHigh: false, now: 2 * HOUR, ...over,
})
const text = (segments: { text: string }[]) => segments.map(s => s.text).join('')

test('banda: sin handoffs muestra el estado vacío', () => {
  const out = text(bandSegments(input(), p))
  expect(out).toContain('◆ Handoff')
  expect(out).toContain('no handoffs yet')
})

test('banda: cuenta guardados, último y mismo HEAD', () => {
  const out = text(bandSegments(input({ rows: [row({}), row({ id: 'b', name: 'b' })] }), p))
  expect(out).toContain('● 2 saved')
  expect(out).toContain('last: auth-refactor 2h ago')
  expect(out).toContain('✓ same HEAD')
})

test('banda: HEAD distinto se marca como cambiado', () => {
  const out = text(bandSegments(input({ rows: [row({ head: 'bbb' })] }), p))
  expect(out).toContain('↻ HEAD differs')
})

test('banda: el checkpoint no cuenta como guardado pero se muestra', () => {
  const out = text(bandSegments(input({ rows: [row({ id: 'checkpoint', name: 'Auto checkpoint', status: 'checkpoint', updatedAt: 2 * HOUR - 300_000 })] }), p))
  expect(out).toContain('no handoffs yet')
  expect(out).toContain('◌ auto 5m ago')
})

test('banda: aviso de contexto alto', () => {
  expect(text(bandSegments(input({ isContextHigh: true }), p))).toContain('⚠ save soon')
  expect(text(bandSegments(input(), p))).not.toContain('save soon')
})

test('banda: con poco ancho conserva lo prioritario', () => {
  const segments = bandSegments(input({ rows: [row({})], isContextHigh: true }), p)
  const out = text(fitSegments(segments, 30))
  expect(out).toContain('◆ Handoff')
  expect(out).toContain('⚠ save soon')
  expect(out).not.toContain('last:')
  expect(out).not.toContain('same HEAD')
})
