// Pruebas de operaciones: argv exactos, revalidación previa, sin flags destructivos y errores legibles.
import { expect, test } from 'claude-code/testing'
import type { RepoContext } from '../hooks/git/snapshot'
import { executeAction } from '../hooks/git/operations'
import { HEADER, fakeDollar, mutations, porcelain, type Recorder } from './fake-engine'

const REPO: RepoContext = { root: '/repo', gitDir: '/repo/.git', name: 'repo', remotes: ['origin'], hookSource: null }
const FORBIDDEN = /--force|-f\b|--hard|clean|checkout --|stash drop|--no-verify/

function assertSafe(rec: Recorder) {
  for (const line of mutations(rec)) expect(line).not.toMatch(FORBIDDEN)
  for (const call of rec.git) expect(call.env?.['GIT_TERMINAL_PROMPT']).toBe('0')
}

const DIRTY = porcelain(
  ...HEADER('main', 'origin/main', 0, 0),
  '1 .M N... 100644 100644 100644 aaaa bbbb src/app.ts',
  '2 R. N... 100644 100644 100644 aaaa bbbb R100 lib/new.ts',
  'lib/old.ts',
  '? docs/new page.md',
  '? .env',
)

test('commit: solo lo seleccionado, sin .env, renombrado completo, mensaje por argv', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: DIRTY })
  const result = await executeAction($, REPO, 'commit', { message: 'feat(app): agrega vista', toggled: [] })
  expect(result.isOk).toBe(true)
  expect(result.text).toMatch(/Committed abc1234 feat\(app\): agrega vista/)

  const add = rec.git.find(call => call.argv[0] === 'add')
  expect(add?.argv).toEqual(['add', '--pathspec-from-file=-', '--pathspec-file-nul'])
  expect(add?.stdin).toBe('docs/new page.md')

  const commit = rec.git.find(call => call.argv[0] === 'commit')
  expect(commit?.argv).toEqual(['commit', '--only', '-m', 'feat(app): agrega vista', '--pathspec-from-file=-', '--pathspec-file-nul'])
  const paths = (commit?.stdin ?? '').split('\0')
  expect(paths).toContain('lib/new.ts')
  expect(paths).toContain('lib/old.ts')
  expect(paths).toContain('src/app.ts')
  expect(paths).not.toContain('.env')
  assertSafe(rec)
})

test('commit: el archivo sensible entra solo si el usuario lo marca', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: DIRTY })
  await executeAction($, REPO, 'commit', { message: 'chore: x', toggled: ['.env'] })
  expect(rec.git.find(call => call.argv[0] === 'add')?.stdin?.split('\0')).toContain('.env')
})

test('pull: fast-forward estricto; divergencia cancelada sin ejecutar nada', async () => {
  const { $, rec: behind } = fakeDollar({ root: '/repo', status: porcelain(...HEADER('main', 'origin/main', 0, 3)) })
  const pulled = await executeAction($, REPO, 'pull', { message: '', toggled: [] })
  expect(pulled.isOk).toBe(true)
  expect(mutations(behind)).toEqual(['pull --ff-only --no-rebase --no-autostash'])
  assertSafe(behind)
})

test('pull divergente: cancelado por la revalidación, cero mutaciones', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: porcelain(...HEADER('main', 'origin/main', 2, 3)) })
  const result = await executeAction($, REPO, 'pull', { message: '', toggled: [] })
  expect(result.isOk).toBe(false)
  expect(result.text).toMatch(/Cancelled: Branches diverged/)
  expect(mutations(rec)).toEqual([])
})

test('push: refspec explícito al upstream; bloqueado si hay entrantes', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: porcelain(...HEADER('feature/x', 'origin/feature/x', 2, 0)) })
  const result = await executeAction($, REPO, 'push', { message: '', toggled: [] })
  expect(result.isOk).toBe(true)
  expect(mutations(rec)).toEqual(['push origin HEAD:refs/heads/feature/x'])
  assertSafe(rec)
})

test('push rechazado por el remoto (otro dispositivo empujó): mensaje accionable, nunca force', async () => {
  const { $, rec } = fakeDollar({
    root: '/repo',
    status: porcelain(...HEADER('main', 'origin/main', 1, 0)),
    replies: { push: { exitCode: 1, stderr: ' ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs' } },
  })
  const result = await executeAction($, REPO, 'push', { message: '', toggled: [] })
  expect(result.isOk).toBe(false)
  expect(result.text).toMatch(/Pull first/)
  expect(mutations(rec)).toEqual(['push origin HEAD:refs/heads/main'])
})

test('publish: rama sin upstream se publica con -u', async () => {
  const { $, rec } = fakeDollar({ root: '/repo', status: porcelain(...HEADER('feat/new', null, 0, 0)) })
  const result = await executeAction($, REPO, 'publish', { message: '', toggled: [] })
  expect(result.isOk).toBe(true)
  expect(mutations(rec)).toEqual(['push -u origin HEAD'])
})

test('commit & push: si el commit falla no se empuja nada', async () => {
  const { $, rec } = fakeDollar({
    root: '/repo',
    status: DIRTY,
    replies: { commit: { exitCode: 128, stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists." } },
  })
  const result = await executeAction($, REPO, 'commitPush', { message: 'feat: x', toggled: [] })
  expect(result.isOk).toBe(false)
  expect(result.text).toMatch(/index\.lock/)
  expect(mutations(rec).some(line => line.startsWith('push'))).toBe(false)
})

test('conflictos: cualquier acción se cancela antes de ejecutar git', async () => {
  const { $, rec } = fakeDollar({
    root: '/repo',
    status: porcelain(...HEADER('main', 'origin/main', 0, 1), 'u UU N... 100644 100644 100644 100644 h1 h2 h3 a.txt'),
  })
  for (const action of ['pull', 'commit', 'push', 'commitPush'] as const) {
    const result = await executeAction($, REPO, action, { message: 'fix: x', toggled: [] })
    expect(result.isOk).toBe(false)
  }
  expect(mutations(rec)).toEqual([])
})

test('sin conexión: el error se clasifica como remoto inalcanzable', async () => {
  const { $ } = fakeDollar({
    root: '/repo',
    status: porcelain(...HEADER('main', 'origin/main', 0, 2)),
    replies: { pull: { exitCode: 1, stderr: 'fatal: unable to access https://x/: Could not resolve host: x' } },
  })
  const result = await executeAction($, REPO, 'pull', { message: '', toggled: [] })
  expect(result.text).toMatch(/Remote unreachable/)
})
