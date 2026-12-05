// Pruebas puras: parser de porcelain v2, archivos sensibles, reglas de recomendación y errores.
import { expect, test } from 'claude-code/testing'
import type { RepoSnapshot } from '../types'
import { evaluate } from '../hooks/domain/recommend'
import { isSelected, isSensitive } from '../hooks/domain/sensitive'
import { countKinds, parseStatusV2, upstreamBranchOf } from '../hooks/git/parse'
import { classifyGitError } from '../hooks/git/run'
import { fitSegments } from '../hooks/ui/band'
import { nextFetchDelay } from '../hooks/monitor'
import { HEADER, porcelain } from './fake-engine'

const DIRTY = porcelain(
  ...HEADER('develop', 'origin/develop', 1, 2),
  '1 .M N... 100644 100644 100644 aaaa bbbb src/app.ts',
  '1 D. N... 100644 000000 000000 aaaa 0000 gone.txt',
  '1 A. N... 000000 100644 100644 0000 cccc staged new.ts',
  '2 R. N... 100644 100644 100644 aaaa bbbb R100 lib/new name.ts',
  'lib/old name.ts',
  '? notes with spaces.md',
  '? .env',
)

test('parse: porcelain v2 con rama, ab, renombrados y rutas con espacios', () => {
  const status = parseStatusV2(DIRTY)
  expect(status.branch).toBe('develop')
  expect(status.upstream).toBe('origin/develop')
  expect(status.ahead).toBe(1)
  expect(status.behind).toBe(2)
  const rename = status.files.find(file => file.kind === 'renamed')
  expect(rename?.path).toBe('lib/new name.ts')
  expect(rename?.origPath).toBe('lib/old name.ts')
  expect(status.files.find(file => file.path === 'notes with spaces.md')?.isUntracked).toBe(true)
  expect(countKinds(status.files)).toEqual({ added: 3, modified: 2, deleted: 1, conflicts: 0 })
})

test('parse: detached, sin upstream y conflictos', () => {
  const detached = parseStatusV2(porcelain('# branch.oid abc', '# branch.head (detached)'))
  expect(detached.isDetached).toBe(true)
  expect(detached.branch).toBe(null)
  expect(detached.upstream).toBe(null)
  const conflict = parseStatusV2(porcelain(...HEADER('main', null, 0, 0), 'u UU N... 100644 100644 100644 100644 h1 h2 h3 merge me.txt'))
  expect(conflict.files[0]?.kind).toBe('conflict')
  expect(conflict.files[0]?.path).toBe('merge me.txt')
  expect(upstreamBranchOf('origin/feature/x')).toBe('feature/x')
})

test('sensibles: se detectan y quedan fuera por defecto, salvo plantillas', () => {
  for (const path of ['.env', 'config/.env.production', 'certs/server.pem', '.ssh/id_rsa', 'credentials.json', 'secrets.yaml', 'prod.tfvars']) {
    expect(isSensitive(path)).toBe(true)
  }
  for (const path of ['.env.example', 'src/env.ts', 'README.md', 'id_rsa.pub']) {
    expect(isSensitive(path)).toBe(false)
  }
  expect(isSelected('.env', [])).toBe(false)
  expect(isSelected('.env', ['.env'])).toBe(true)
  expect(isSelected('src/a.ts', ['src/a.ts'])).toBe(false)
})

function snap(partial: Partial<RepoSnapshot>): RepoSnapshot {
  return {
    root: '/repo', name: 'repo', branch: 'main', isDetached: false, upstream: 'origin/main', remote: 'origin',
    ahead: 0, behind: 0, files: [], inProgress: null, hookSource: null, hash: 'h', ...partial,
  }
}
const FILE = { path: 'a.ts', kind: 'modified' as const, isUntracked: false }

test('recomendación: tabla de estados y bloqueos de seguridad', () => {
  // Remoto por delante, sin trabajo local: Pull.
  expect(evaluate(snap({ behind: 2 }), 0).recommended).toBe('pull')
  // Cambios locales sincronizado: Commit & Push.
  expect(evaluate(snap({ files: [FILE] }), 1).recommended).toBe('commitPush')
  // Cambios con remoto por delante: Pull primero; Push y Commit & Push deshabilitados.
  const behindDirty = evaluate(snap({ files: [FILE], behind: 1 }), 1)
  expect(behindDirty.recommended).toBe('pull')
  expect(behindDirty.gates.push.isEnabled).toBe(false)
  expect(behindDirty.gates.commitPush.isEnabled).toBe(false)
  // Commits salientes: Push.
  expect(evaluate(snap({ ahead: 3 }), 0).recommended).toBe('push')
  // Divergencia: ni Pull (no ff) ni Push; aviso.
  const diverged = evaluate(snap({ ahead: 1, behind: 1 }), 0)
  expect(diverged.recommended).toBe(null)
  expect(diverged.gates.pull.isEnabled).toBe(false)
  expect(diverged.gates.push.isEnabled).toBe(false)
  expect(diverged.banner?.tone).toBe('warning')
  // Sin upstream: Commit y luego Publish.
  const unpublished = evaluate(snap({ upstream: null, files: [FILE] }), 1)
  expect(unpublished.recommended).toBe('commit')
  expect(unpublished.gates.commitPush.isEnabled).toBe(false)
  expect(evaluate(snap({ upstream: null }), 0).recommended).toBe('publish')
  // Detached: nada que sincronizar.
  expect(evaluate(snap({ isDetached: true, branch: null, behind: 1 }), 0).gates.pull.isEnabled).toBe(false)
  // Conflictos u operación en curso: todo bloqueado.
  const conflict = evaluate(snap({ files: [{ path: 'x', kind: 'conflict', isUntracked: false }], behind: 1 }), 1)
  expect(Object.values(conflict.gates).every(gate => !gate.isEnabled)).toBe(true)
  expect(evaluate(snap({ inProgress: 'rebase', ahead: 1 }), 0).recommended).toBe(null)
  // Limpio y sincronizado: nada.
  expect(evaluate(snap({}), 0).recommended).toBe(null)
  // Archivos sin seleccionar: Commit deshabilitado con motivo.
  const none = evaluate(snap({ files: [FILE] }), 0).gates.commit
  expect(none.isEnabled ? '' : none.reason).toMatch(/No files selected/)
})

test('errores de git: clasificación accionable', () => {
  expect(classifyGitError('fatal: Authentication failed for https://x')).toBe('auth')
  expect(classifyGitError('fatal: could not read Username for https://x: terminal prompts disabled')).toBe('auth')
  expect(classifyGitError('fatal: unable to access: Could not resolve host: github.com')).toBe('offline')
  expect(classifyGitError(' ! [rejected]        main -> main (fetch first)')).toBe('nonFastForward')
  expect(classifyGitError('fatal: Not possible to fast-forward, aborting.')).toBe('nonFastForward')
  expect(classifyGitError("fatal: Unable to create '/r/.git/index.lock': File exists.")).toBe('locked')
  expect(classifyGitError('error: Your local changes to the following files would be overwritten by merge')).toBe('wouldOverwrite')
  expect(classifyGitError('something else')).toBe('unknown')
})

test('monitor: backoff exponencial con tope de 15 minutos', () => {
  expect(nextFetchDelay(120_000, 0)).toBe(120_000)
  expect(nextFetchDelay(120_000, 1)).toBe(240_000)
  expect(nextFetchDelay(120_000, 20)).toBe(15 * 60_000)
})

test('banda: los segmentos se ajustan al ancho por prioridad', () => {
  const segments = [
    { text: 'AAAA', color: 'x', priority: 0 },
    { text: 'BBBB', color: 'x', priority: 3 },
    { text: 'CC', color: 'x', priority: 1 },
  ]
  expect(fitSegments(segments, 6).map(segment => segment.text)).toEqual(['AAAA', 'CC'])
  expect(fitSegments(segments, 100).length).toBe(3)
})
