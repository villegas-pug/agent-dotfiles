// Pruebas de sugerencias: heurística, validación, prompt mínimo y caché (sin llamadas repetidas a la IA).
import { expect, test } from 'claude-code/testing'
import type { VcsDiffFile } from 'claude-code'
import type { FileChange } from '../types'
import { buildPromptBody, heuristicMessage, lintMessage, parseModelReply, suggest } from '../hooks/ai/suggest'
import { fakeDollar } from './fake-engine'

const FILES: FileChange[] = [
  { path: 'src/dashboard/view.ts', kind: 'modified', isUntracked: false },
  { path: '.env', kind: 'modified', isUntracked: false },
]
const DIFF: VcsDiffFile[] = [
  { path: 'src/dashboard/view.ts', renamedFrom: null, added: 3, removed: 1, isBinary: false, isUntracked: false, patch: '@@ -1 +1,3 @@\n-old\n+new\n+more\n+lines' },
  { path: '.env', renamedFrom: null, added: 1, removed: 1, isBinary: false, isUntracked: false, patch: '@@ -1 +1 @@\n-TOKEN=a\n+TOKEN=b' },
  { path: 'package-lock.json', renamedFrom: null, added: 900, removed: 800, isBinary: false, isUntracked: false, patch: '@@ huge @@' },
]

test('heurística: tipo por rutas, scope común y descripción en el idioma elegido', () => {
  expect(heuristicMessage([{ path: 'docs/guide.md', kind: 'modified', isUntracked: false }], 'es')).toBe('docs(docs): actualiza guide.md')
  expect(heuristicMessage([{ path: 'claude/a.json', kind: 'modified', isUntracked: false }, { path: 'claude/b.json', kind: 'modified', isUntracked: false }], 'es'))
    .toBe('chore(claude): actualiza 2 archivos')
  expect(heuristicMessage([{ path: 'src/ui/new.ts', kind: 'added', isUntracked: true }], 'en')).toBe('feat(ui): add new.ts')
})

test('validación Conventional Commits', () => {
  expect(lintMessage('feat(dashboard): improve responsive layout')).toBe(null)
  expect(lintMessage('improve layout')).toMatch(/Conventional/)
  expect(lintMessage('')).toMatch(/empty/)
})

test('respuesta del modelo: JSON válido, inválido y tipo desconocido', () => {
  expect(parseModelReply('{"type":"fix","scope":"api","description":"corrige timeout."}')).toBe('fix(api): corrige timeout')
  expect(parseModelReply('{"type":"fix","scope":"","description":"x"}')).toBe('fix: x')
  expect(parseModelReply('not json')).toBe(null)
  expect(parseModelReply('{"type":"wip","scope":"","description":"x"}')).toBe(null)
})

test('prompt: excluye archivos sensibles y ruido, respeta el presupuesto', () => {
  const body = buildPromptBody(DIFF)
  expect(body).toMatch(/src\/dashboard\/view\.ts/)
  expect(body).not.toMatch(/TOKEN/)
  expect(body).not.toMatch(/\.env/)
  expect(body).not.toMatch(/@@ huge @@/)
  expect(buildPromptBody([{ ...DIFF[0]!, patch: 'x'.repeat(50_000) }]).length).toBeLessThan(8_000)
})

test('caché: el mismo diff no vuelve a llamar a la IA; Regenerate sí', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: '' })
  const input = { files: FILES, diff: DIFF, language: 'es' as const, isAiEnabled: true, force: false }

  const first = await suggest($, input)
  expect(first.source).toBe('ai')
  expect(first.message).toBe('feat(app): agrega pantalla')
  expect(rec.modelCalls).toBe(1)

  await suggest($, input)
  expect(rec.modelCalls).toBe(1)

  await suggest($, { ...input, force: true })
  expect(rec.modelCalls).toBe(2)
  expect(rec.prompts.every(prompt => !prompt.includes('TOKEN'))).toBe(true)
})

test('sin IA o con fallo del modelo: heurística sin tokens', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: '', modelReply: 'garbage' })
  const off = await suggest($, { files: FILES, diff: DIFF, language: 'es', isAiEnabled: false, force: false })
  expect(off.source).toBe('heuristic')
  expect(rec.modelCalls).toBe(0)
  const broken = await suggest($, { files: FILES, diff: DIFF, language: 'es', isAiEnabled: true, force: false })
  expect(broken.source).toBe('heuristic')
  expect(rec.modelCalls).toBe(1)
})
