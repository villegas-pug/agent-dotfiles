// Pruebas del nombre visible de un servicio: una sola línea, 1-24 caracteres.
import { expect, test } from 'claude-code/testing'
import { normalizeName } from '../hooks/util'

test('acepta un nombre de una línea y recorta los extremos', () => {
  expect(normalizeName('  Web  ')).toEqual({ isOk: true, value: 'Web' })
  expect(normalizeName('API principal')).toEqual({ isOk: true, value: 'API principal' })
})

test('acepta 24 caracteres y rechaza 25', () => {
  expect(normalizeName('a'.repeat(24)).isOk).toBe(true)
  expect(normalizeName('a'.repeat(25)).isOk).toBe(false)
})

test('rechaza un nombre vacío o con saltos de línea', () => {
  expect(normalizeName('   ').isOk).toBe(false)
  expect(normalizeName('web\napi').isOk).toBe(false)
  expect(normalizeName('web\rapi').isOk).toBe(false)
})
