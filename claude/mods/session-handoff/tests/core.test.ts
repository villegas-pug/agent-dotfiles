// Pruebas puras: proyecto, formato, hechos, validación Git, narrativa de Haiku y persistencia.
import { expect, test } from 'claude-code/testing'
import type { EngineInterface, ProcessRunInit } from 'claude-code'
import type { Handoff, HandoffMeta } from '../types'
import { extractFacts, factSections, relPath, type MessageLike } from '../hooks/extract/facts'
import { buildDigest } from '../hooks/extract/digest'
import { parsePorcelainZ } from '../hooks/git/snapshot'
import { describeNameStatus, validateGit } from '../hooks/git/validate'
import { normalizeRemote, projectOf } from '../hooks/project'
import { orderSections } from '../hooks/build'
import { parseBody, parseFile, removeSectionAt, renderBody, renderFile, renderForModel } from '../hooks/store/format'
import { deleteHandoff, listHandoffs, readHandoff, writeHandoff } from '../hooks/store/handoffs'
import { parseNarrative } from '../hooks/summarize/haiku'

const META: HandoffMeta = {
  v: 1,
  id: 'auth-refactor',
  name: 'Auth refactor --> x',
  project: { key: 'repo-1234abcd', label: 'repo' },
  status: 'ready',
  createdAt: 1,
  updatedAt: 2,
  sessionId: 's1',
  model: 'opus',
  git: { branch: 'main', head: 'abcdef1234567890', dirty: ['a.ts'] },
  files: ['src/a.ts'],
  source: 'deterministic',
}

const HANDOFF: Handoff = {
  meta: META,
  sections: [
    { id: 'objective', title: 'Objective', body: 'Migrate auth', provenance: 'inferred' },
    { id: 'files', title: 'Files', body: '- src/a.ts', provenance: 'verified' },
  ],
}

test('proyecto: remotos equivalentes comparten clave y no filtran credenciales', () => {
  expect(normalizeRemote('git@github.com:Owner/Repo.git')).toBe('github.com/owner/repo')
  expect(normalizeRemote('https://user:token@github.com/Owner/Repo.git')).toBe('github.com/owner/repo')
  expect(normalizeRemote('ssh://git@host:2222/o/r.git')).toBe('host:2222/o/r')
  const a = projectOf({ remote: 'git@github.com:o/r.git', root: 'C:\\x\\r', name: null })
  const b = projectOf({ remote: 'https://github.com/o/r', root: '/home/y/r', name: null })
  const other = projectOf({ remote: 'https://github.com/o/other', root: '/home/y/r', name: null })
  expect(a.key).toBe(b.key)
  expect(a.key).not.toBe(other.key)
  expect(a.key).not.toMatch(/token|user/)
})

test('formato: ida y vuelta con metadatos que contienen «-->»', () => {
  const parsed = parseFile(renderFile(HANDOFF))
  expect(parsed?.meta.name).toBe('Auth refactor --> x')
  expect(parsed?.sections.map(section => section.id)).toEqual(['objective', 'files'])
  expect(parsed?.sections[1]?.provenance).toBe('verified')
  expect(parseFile('sin metadatos')).toBe(null)
})

test('formato: borrador editable, secciones nuevas y eliminación por posición', () => {
  const text = '# Mi tarea\n\n## Objective · inferred\nA\n\n## Notas propias\nB\n'
  const parsed = parseBody(text)
  expect(parsed.name).toBe('Mi tarea')
  expect(parsed.sections.map(section => section.id)).toEqual(['objective', 'custom'])
  expect(parsed.sections[1]?.provenance).toBe('inferred')
  expect(parseBody(removeSectionAt(text, 0)).sections.map(section => section.title)).toEqual(['Notas propias'])
})

test('formato: el texto para el modelo no incluye metadatos y declara la procedencia', () => {
  const text = renderForModel(HANDOFF)
  expect(text).toMatch(/Handoff: Auth refactor/)
  expect(text).toMatch(/branch main @ abcdef1/)
  expect(text).toMatch(/## Files · verified/)
  expect(text).not.toMatch(/<!--/)
})

const MESSAGES: MessageLike[] = [
  { role: 'user', text: 'Migra la autenticación a OAuth', toolUses: [] },
  {
    role: 'assistant',
    text: 'Empiezo',
    toolUses: [
      { tool: 'Edit', input: { file_path: 'C:\\repo\\src\\auth.ts' }, text: 'ok' },
      { tool: 'Write', input: { file_path: 'C:\\repo\\src\\new.ts' }, text: 'ok' },
      { tool: 'Edit', input: { file_path: 'C:\\repo\\src\\broken.ts' }, text: 'fail', isError: true },
      { tool: 'TodoWrite', input: { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }] }, text: 'ok' },
      { tool: 'Bash', input: { command: 'npx vitest run' }, text: '1 failed', isError: true },
      { tool: 'Bash', input: { command: 'git status' }, text: 'clean' },
      { tool: 'ExitPlanMode', input: { plan: '1. Hacer X' }, text: 'User approved. Saved to C:\\Users\\u\\.claude\\plans\\x.md' },
    ],
  },
]

test('hechos: archivos relativos, tareas, pruebas, plan aprobado; ignora ediciones fallidas', () => {
  const facts = extractFacts(MESSAGES, 'C:/repo')
  expect(facts.firstRequest).toBe('Migra la autenticación a OAuth')
  expect(facts.files).toEqual(['src/new.ts', 'src/auth.ts'])
  expect(facts.tasks).toEqual({ done: ['A'], pending: ['B'] })
  expect(facts.tests).toEqual([{ command: 'npx vitest run', isOk: false }])
  expect(facts.plan?.isApproved).toBe(true)
  expect(facts.plan?.path).toMatch(/plans.x\.md$/)
  expect(relPath('C:\\Repo\\src\\a.ts', 'c:/repo')).toBe('src/a.ts')
})

test('hechos: un plan rechazado no se marca como aprobado y sin hechos no hay secciones', () => {
  const rejected: MessageLike[] = [{ role: 'assistant', text: '', toolUses: [{ tool: 'ExitPlanMode', input: { plan: 'P' }, text: "User doesn't want to proceed" }] }]
  expect(extractFacts(rejected, '/r').plan?.isApproved).toBe(false)
  expect(factSections(extractFacts([], '/r'), null)).toEqual([])
})

test('secciones deterministas llevan procedencia verificada y estado Git', () => {
  const sections = factSections(extractFacts(MESSAGES, 'C:/repo'), { root: 'C:/repo', branch: 'main', head: 'abcdef1234', dirty: ['a.ts'] })
  const byId = Object.fromEntries(sections.map(section => [section.id, section]))
  expect(byId['plan']?.provenance).toBe('approved')
  expect(byId['files']?.provenance).toBe('verified')
  expect(byId['tests']?.body).toMatch(/✗ `npx vitest run`/)
  expect(byId['repo']?.body).toMatch(/Branch: main/)
})

test('digest: acotado aunque la conversación sea enorme', () => {
  const big: MessageLike[] = Array.from({ length: 200 }, (_, i) => ({ role: 'user', text: `mensaje ${i} ${'x'.repeat(3000)}`, toolUses: [] }))
  const digest = buildDigest(big, extractFacts(big, '/r'))
  expect(digest.length).toBeLessThanOrEqual(12_000)
})

test('digest: conserva una restricción dada por el usuario al inicio de una sesión larga', () => {
  const long: MessageLike[] = [
    { role: 'user', text: 'Migra la autenticación', toolUses: [] },
    { role: 'user', text: 'IMPORTANTE: no uses dependencias externas', toolUses: [] },
    ...Array.from({ length: 60 }, (_, i): MessageLike => ({ role: i % 2 ? 'assistant' : 'user', text: `paso ${i} ${'y'.repeat(200)}`, toolUses: [] })),
  ]
  const digest = buildDigest(long, extractFacts(long, '/r'))
  expect(digest).toMatch(/no uses dependencias externas/)
})

const ASKED = (extra: Partial<MessageLike['toolUses'][number]>): MessageLike[] => [
  { role: 'assistant', text: '', toolUses: [{ tool: 'AskUserQuestion', input: { questions: [] }, ...extra }] },
]

test('decisiones: respuestas a AskUserQuestion desde el resultado estructurado', () => {
  const facts = extractFacts(ASKED({ result: { answers: { '¿Qué enfoque?': 'Determinista', '¿Otro?': 3 } }, text: 'ok' }), '/r')
  expect(facts.decisions).toEqual([{ question: '¿Qué enfoque?', answer: 'Determinista' }])
})

test('decisiones: desde el texto «"pregunta"="respuesta"»; formato desconocido no añade nada', () => {
  const fromText = extractFacts(ASKED({ text: 'User has answered your questions: "¿Carga?"="Marketplace local", "¿IA?"="Haiku". You can now continue' }), '/r')
  expect(fromText.decisions).toEqual([
    { question: '¿Carga?', answer: 'Marketplace local' },
    { question: '¿IA?', answer: 'Haiku' },
  ])
  expect(extractFacts(ASKED({ text: 'respuesta libre sin formato' }), '/r').decisions).toEqual([])
  expect(extractFacts(ASKED({ text: '"a"="b"', isError: true }), '/r').decisions).toEqual([])
})

test('decisiones: una respuesta posterior a la misma pregunta reemplaza a la anterior', () => {
  const twice: MessageLike[] = [
    ...ASKED({ text: '"¿IA?"="No"' }),
    ...ASKED({ text: '"¿IA?"="Sí"' }),
  ]
  expect(extractFacts(twice, '/r').decisions).toEqual([{ question: '¿IA?', answer: 'Sí' }])
})

test('secciones: «Approved decisions» es verificada por aprobación y va antes de «Decisions»', () => {
  const facts = extractFacts(ASKED({ text: '"¿IA?"="Haiku"' }), '/r')
  const sections = factSections(facts, null)
  expect(sections[0]?.id).toBe('approvedDecisions')
  expect(sections[0]?.provenance).toBe('approved')
  expect(sections[0]?.body).toBe('- ¿IA? → Haiku')
  const draft = renderBody('t', [
    { id: 'decisions', title: 'Decisions', body: 'x', provenance: 'inferred' },
    ...sections,
  ])
  const ids = parseBody(draft).sections.map(section => section.id)
  expect(ids).toEqual(['decisions', 'approvedDecisions'])
  expect(orderSections(parseBody(draft).sections).map(section => section.id)).toEqual(['approvedDecisions', 'decisions'])
})

test('git: porcelain -z con renombrados y notas por tipo de cambio', () => {
  expect(parsePorcelainZ(' M a.ts\0R  new.ts\0old.ts\0?? n.md\0')).toEqual(['a.ts', 'new.ts', 'n.md'])
  expect(describeNameStatus('M\ta.ts\n').level).toBe('changed')
  expect(describeNameStatus('M\ta.ts\nD\tb.ts\n').level).toBe('stale')
  expect(describeNameStatus('R100\told.ts\tnew.ts\n').notes[0]).toMatch(/old\.ts → new\.ts/)
})

/** $ mínimo cuyo git responde por prefijo de argv; registra cada comando. */
function gitDollar(replies: Record<string, { exitCode?: number; stdout?: string }>) {
  const calls: string[] = []
  const $ = {
    process: {
      run: async (argv: readonly string[], _init?: ProcessRunInit) => {
        const line = argv.slice(1).join(' ')
        calls.push(line)
        const hit = Object.entries(replies).find(([prefix]) => line.startsWith(prefix))?.[1]
        return { exitCode: hit?.exitCode ?? 0, stdout: hit?.stdout ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      },
    },
  } as unknown as EngineInterface
  return { $, calls }
}

const SAVED = { git: { branch: 'main', head: 'abcdef1234567890', dirty: [] as string[] }, files: ['src/a.ts'] }

test('validación: sin cambios es fresh y solo lee', async () => {
  const { $, calls } = gitDollar({})
  const drift = await validateGit($, '/r', SAVED, { root: '/r', branch: 'main', head: 'abcdef1234567890', dirty: [] })
  expect(drift.level).toBe('fresh')
  expect(calls.every(line => /^(cat-file|rev-list|diff)\b/.test(line))).toBe(true)
})

test('validación: rama distinta y commits nuevos → changed; HEAD inexistente → stale', async () => {
  const changed = gitDollar({ 'rev-list': { stdout: '3\n' } })
  const drift = await validateGit(changed.$, '/r', SAVED, { root: '/r', branch: 'feat', head: 'ffff', dirty: [] })
  expect(drift.level).toBe('changed')
  expect(drift.notes.join(' ')).toMatch(/branch: main → feat/)
  expect(drift.notes.join(' ')).toMatch(/3 new commits/)

  const gone = gitDollar({ 'cat-file': { exitCode: 128 } })
  const stale = await validateGit(gone.$, '/r', SAVED, { root: '/r', branch: 'main', head: 'ffff', dirty: [] })
  expect(stale.level).toBe('stale')
  expect(stale.notes.join(' ')).toMatch(/no longer exists/)
})

test('validación: archivos borrados o renombrados → stale; fuera de un repositorio → stale', async () => {
  const renamed = gitDollar({ diff: { stdout: 'R100\tsrc/a.ts\tsrc/b.ts\n' }, 'rev-list': { stdout: '0\n' } })
  const drift = await validateGit(renamed.$, '/r', SAVED, { root: '/r', branch: 'main', head: 'ffff', dirty: [] })
  expect(drift.level).toBe('stale')
  expect((await validateGit(renamed.$, '/r', SAVED, null)).level).toBe('stale')
})

test('Haiku: respuesta válida, parcial e inválida', () => {
  const ok = parseNarrative('{"name":"Auth","objective":"Migrar","state":"","requirements":"","decisions":"","risks":"","next":"- A"}')
  expect(ok?.name).toBe('Auth')
  expect(ok?.sections).toEqual({ objective: 'Migrar', next: '- A' })
  expect(parseNarrative('no json')).toBe(null)
  expect(parseNarrative('{"x":1}')).toBe(null)
})

/** $ en memoria con fs y env para probar la persistencia sin disco. */
function storeDollar() {
  const files = new Map<string, string>()
  const $ = {
    env: { get: async (name: string) => (name === 'CLAUDE_CONFIG_DIR' ? '/cfg' : undefined) },
    fs: {
      read: async (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw new Error('ENOENT')
        return text
      },
      write: async (path: string, text: string) => void files.set(path, text),
      remove: async (path: string) => void files.delete(path),
      list: async (dir: string) =>
        [...files.keys()].filter(path => path.startsWith(`${dir}/`)).map(path => ({ name: path.slice(dir.length + 1), kind: 'file' })),
    },
  } as unknown as EngineInterface
  return { $, files }
}

test('persistencia: guarda, lista, lee y borra; los archivos viven fuera del repositorio', async () => {
  const { $, files } = storeDollar()
  await writeHandoff($, HANDOFF, 20)
  expect([...files.keys()]).toEqual(['/cfg/handoffs/repo-1234abcd/auth-refactor.md'])
  expect((await listHandoffs($, 'repo-1234abcd')).map(meta => meta.id)).toEqual(['auth-refactor'])
  expect((await readHandoff($, 'repo-1234abcd', 'auth-refactor'))?.sections.length).toBe(2)
  await deleteHandoff($, 'repo-1234abcd', 'auth-refactor')
  expect(await listHandoffs($, 'repo-1234abcd')).toEqual([])
})

test('aislamiento: un archivo copiado a otro proyecto no se puede recuperar', async () => {
  const { $, files } = storeDollar()
  await writeHandoff($, HANDOFF, 20)
  files.set('/cfg/handoffs/other-99999999/auth-refactor.md', files.get('/cfg/handoffs/repo-1234abcd/auth-refactor.md') ?? '')
  expect(await readHandoff($, 'other-99999999', 'auth-refactor')).toBe(null)
  expect(await listHandoffs($, 'other-99999999')).toEqual([])
})

test('tope por proyecto: elimina los más antiguos y respeta el checkpoint', async () => {
  const { $ } = storeDollar()
  const make = (id: string, updatedAt: number, status: HandoffMeta['status'] = 'ready'): Handoff => ({ ...HANDOFF, meta: { ...META, id, updatedAt, status } })
  await writeHandoff($, make('checkpoint', 1, 'checkpoint'), 2)
  await writeHandoff($, make('a', 10), 2)
  await writeHandoff($, make('b', 20), 2)
  await writeHandoff($, make('c', 30), 2)
  const ids = (await listHandoffs($, 'repo-1234abcd')).map(meta => meta.id).sort()
  expect(ids).toEqual(['b', 'c', 'checkpoint'])
})
