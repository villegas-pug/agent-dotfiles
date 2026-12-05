// Validación de integración contra git REAL, en un directorio temporal aislado (nunca toca tus repos):
// un remoto bare y dos clones (dispositivos A y B). Ejercita el código del mod tal cual
// (readSnapshot, evaluate, executeAction, fetchRemote) con un adaptador de $ sobre procesos reales.
//
// Uso:  bun claude/mods/gitflow/sandbox/real-git.ts
// Aislamiento: GIT_CONFIG_GLOBAL vacío, GIT_CONFIG_NOSYSTEM=1, identidad por variables de entorno.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineInterface, ProcessRunInit } from 'claude-code'
import { evaluate } from '../hooks/domain/recommend'
import { executeAction, fetchRemote } from '../hooks/git/operations'
import { classifyGitError } from '../hooks/git/run'
import { detectRepo, readSnapshot, type RepoContext } from '../hooks/git/snapshot'

const base = mkdtempSync(join(tmpdir(), 'gitflow-sandbox-'))
const emptyConfig = join(base, 'empty.gitconfig')
writeFileSync(emptyConfig, '')

const ENV: Record<string, string> = {
  ...(process.env as Record<string, string>),
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'GitFlow Sandbox',
  GIT_AUTHOR_EMAIL: 'sandbox@example.invalid',
  GIT_COMMITTER_NAME: 'GitFlow Sandbox',
  GIT_COMMITTER_EMAIL: 'sandbox@example.invalid',
}

function spawn(cwd: string, args: readonly string[], init?: ProcessRunInit) {
  const result = Bun.spawnSync({
    cmd: ['git', ...args],
    cwd,
    env: { ...ENV, ...(init?.env ?? {}) },
    stdin: init?.stdin !== undefined ? Buffer.from(init.stdin) : 'ignore',
    timeout: init?.timeoutMs ?? 30_000,
  })
  return { exitCode: result.exitCode ?? 1, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

/** git de preparación (simula lo que hace el usuario en cada dispositivo). */
function git(cwd: string, ...args: string[]): string {
  const result = spawn(cwd, args)
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} → ${result.stderr}`)
  return result.stdout.trim()
}

// Adaptador mínimo de $: lo mismo que usa el mod en producción, servido por procesos reales.
const $ = {
  process: {
    run: async (argv: readonly string[], init?: ProcessRunInit) => {
      const { cwd = '.', ...rest } = init ?? {}
      const result = spawn(cwd, argv.slice(1), rest)
      return { ...result, isStdoutTruncated: false, isStderrTruncated: false }
    },
  },
  fs: {
    exists: async (path: string) => existsSync(path),
    list: async (path: string) => readdirSync(path, { withFileTypes: true }).map(entry => ({
      name: entry.name, kind: entry.isDirectory() ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false,
    })),
  },
  vcs: { detect: async () => { throw new Error('sin vcs.detect: se usa rev-parse') } },
} as unknown as EngineInterface

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${!condition && detail ? `\n      ${detail}` : ''}`)
  if (!condition) failures++
}

async function snapshotOf(repo: RepoContext) {
  const snap = await readSnapshot($, repo)
  if (!snap) throw new Error('snapshot ilegible')
  return snap
}

const write = (dir: string, file: string, text: string) => {
  mkdirSync(join(dir, file, '..'), { recursive: true })
  writeFileSync(join(dir, file), text)
}

try {
  // ── Preparación: remoto + dispositivo A con commit inicial + dispositivo B ──
  const remote = join(base, 'remote.git')
  git(base, 'init', '--bare', '-b', 'main', remote)
  const pathA = join(base, 'device-a')
  const pathB = join(base, 'device-b')
  git(base, 'clone', remote, pathA)
  git(pathA, 'switch', '-c', 'main')
  write(pathA, 'README.md', 'hola\n')
  write(pathA, 'a.txt', 'archivo a\n')
  write(pathA, 'shared.txt', 'línea original\n')
  git(pathA, 'add', '.')
  git(pathA, 'commit', '-m', 'chore: inicial')
  git(pathA, 'push', '-u', 'origin', 'main')
  git(base, 'clone', remote, pathB)

  const repoA = await detectRepo($, pathA)
  check('detección del repositorio (fallback rev-parse)', repoA !== null && repoA.remotes.includes('origin'))
  if (!repoA) throw new Error('sin repo A')
  check('sin hooks activos en un repo limpio', repoA.hookSource === null, String(repoA.hookSource))

  // ── 1. Cambio remoto desde otro dispositivo → fetch → Pull recomendado → ff ──
  write(pathB, 'from-b.txt', 'hecho en B\n')
  git(pathB, 'add', '.')
  git(pathB, 'commit', '-m', 'feat: cambio en B')
  git(pathB, 'push')
  check('fetch en segundo plano', (await fetchRemote($, repoA)).isOk)
  let snap = await snapshotOf(repoA)
  check('A ve 1 commit entrante sin tocar sus archivos', snap.behind === 1 && !existsSync(join(pathA, 'from-b.txt')))
  check('Pull es la acción recomendada', evaluate(snap, 0).recommended === 'pull')
  let result = await executeAction($, repoA, 'pull', { message: '', toggled: [] })
  check('pull --ff-only aplica el cambio de B', result.isOk && existsSync(join(pathA, 'from-b.txt')), result.text)

  // ── 2. Commit selectivo + push: renombrado, espacios, unicode y .env excluido ──
  git(pathA, 'mv', 'a.txt', 'b.txt')
  write(pathA, 'README.md', 'hola mundo\n')
  write(pathA, 'docs/new page.md', '# nueva\n')
  write(pathA, 'ñandú.txt', 'unicode\n')
  write(pathA, '.env', 'TOKEN=secreto\n')
  snap = await snapshotOf(repoA)
  check('status: renombrado con ruta original', snap.files.some(file => file.kind === 'renamed' && file.path === 'b.txt' && file.origPath === 'a.txt'))
  check('status: rutas con espacios y unicode', snap.files.some(file => file.path === 'docs/new page.md') && snap.files.some(file => file.path === 'ñandú.txt'))
  check('Commit & Push recomendado', evaluate(snap, snap.files.length - 1).recommended === 'commitPush')
  result = await executeAction($, repoA, 'commitPush', { message: 'feat(docs): agrega página', toggled: [] })
  check('commit & push correcto', result.isOk, result.text)
  const changed = git(pathA, '-c', 'core.quotepath=false', 'show', '--name-status', '--format=', 'HEAD')
  check('el commit incluye renombrado, README, espacios y unicode', /R\d*\s+a\.txt\s+b\.txt/.test(changed) && /README\.md/.test(changed) && /new page\.md/.test(changed) && /ñandú/.test(changed), changed)
  check('.env NO se commitea y sigue sin rastrear', !/\.env/.test(changed) && git(pathA, 'status', '--porcelain').includes('?? .env'))
  git(pathA, 'fetch')
  check('el remoto tiene el commit (push real)', git(pathA, 'rev-parse', 'HEAD') === git(pathA, 'rev-parse', 'origin/main'))

  // ── 3. Cambios simultáneos: A y B commitean; B empuja primero ──
  git(pathB, 'pull', '--ff-only')
  write(pathA, 'shared.txt', 'versión de A\n')
  result = await executeAction($, repoA, 'commit', { message: 'fix: versión de A', toggled: ['.env'] })
  check('commit local en A (con .env marcado a mano se incluye)', result.isOk && git(pathA, 'show', '--name-only', '--format=', 'HEAD').includes('.env'), result.text)
  write(pathB, 'shared.txt', 'versión de B\n')
  git(pathB, 'commit', '-am', 'fix: versión de B')
  git(pathB, 'push')
  const headBefore = git(pathA, 'rev-parse', 'HEAD')
  result = await executeAction($, repoA, 'push', { message: '', toggled: [] })
  check('push de A rechazado (B empujó antes): mensaje accionable, sin force', !result.isOk && /Pull first/.test(result.text), result.text)
  await fetchRemote($, repoA)
  snap = await snapshotOf(repoA)
  const plan = evaluate(snap, 0)
  check('divergencia detectada (↑1 ↓1)', snap.ahead === 1 && snap.behind === 1)
  check('divergencia: Pull y Push deshabilitados, aviso visible', !plan.gates.pull.isEnabled && !plan.gates.push.isEnabled && plan.banner?.tone === 'warning')
  result = await executeAction($, repoA, 'pull', { message: '', toggled: [] })
  check('pull en divergencia cancelado por revalidación', !result.isOk && /Cancelled/.test(result.text), result.text)
  check('sin pérdida de información: HEAD de A intacto', git(pathA, 'rev-parse', 'HEAD') === headBefore)

  // ── 4. Conflicto (el usuario integra a mano) → todo bloqueado ──
  const merge = spawn(pathA, ['merge', 'origin/main'])
  check('merge manual produce conflicto', merge.exitCode !== 0)
  snap = await snapshotOf(repoA)
  check('conflicto UU y merge en curso detectados', snap.files.some(file => file.kind === 'conflict') && snap.inProgress === 'merge')
  check('con conflicto ninguna acción está habilitada', Object.values(evaluate(snap, 1).gates).every(gate => !gate.isEnabled))
  git(pathA, 'merge', '--abort')

  // ── 5. Desconexión y recuperación ──
  git(pathA, 'remote', 'set-url', 'origin', 'https://gitflow-sandbox.invalid/repo.git')
  const offline = await fetchRemote($, repoA)
  check('remoto inalcanzable clasificado como offline, sin prompt', !offline.isOk && offline.kind === 'offline', offline.isOk ? '' : `${offline.kind}: ${offline.message}`)
  git(pathA, 'remote', 'set-url', 'origin', remote)
  check('recuperación tras volver la conexión', (await fetchRemote($, repoA)).isOk)

  // ── 6. Lock de otro proceso git ──
  writeFileSync(join(pathA, '.git', 'index.lock'), '')
  write(pathA, 'README.md', 'con lock\n')
  result = await executeAction($, repoA, 'commit', { message: 'docs: lock', toggled: [] })
  check('index.lock: commit falla con mensaje claro', !result.isOk && /lock/i.test(result.text), result.text)
  rmSync(join(pathA, '.git', 'index.lock'))
  check('clasificación de lock', classifyGitError("fatal: Unable to create 'x/.git/index.lock': File exists.") === 'locked')
  git(pathA, 'checkout', '--', 'README.md')

  // ── 7. Rama sin upstream → Publish ──
  git(pathA, 'switch', '-c', 'feat/x')
  snap = await snapshotOf(repoA)
  check('rama nueva sin upstream: Publish recomendado', snap.upstream === null && evaluate(snap, 0).recommended === 'publish')
  result = await executeAction($, repoA, 'publish', { message: '', toggled: [] })
  snap = await snapshotOf(repoA)
  check('publish con -u establece el upstream', result.isOk && snap.upstream === 'origin/feat/x', result.text)

  // ── 8. HEAD desacoplado ──
  git(pathA, 'switch', '--detach')
  snap = await snapshotOf(repoA)
  const detached = evaluate(snap, 0)
  check('detached: sin acciones de sincronización', snap.isDetached && !detached.gates.pull.isEnabled && !detached.gates.push.isEnabled)

  // ── 9. Hooks presentes ──
  mkdirSync(join(pathA, '.husky'))
  const withHooks = await detectRepo($, pathA)
  check('hooks (.husky) detectados para el aviso de doble confirmación', withHooks?.hookSource === '.husky', String(withHooks?.hookSource))

  // ── 10. Discard reversible (equivalente a git restore . con copia) y Undo ──
  const readme = readFileSync(join(pathA, 'README.md'), 'utf8')
  writeFileSync(join(pathA, 'README.md'), 'editado sin commitear\n')
  rmSync(join(pathA, 'b.txt'))
  writeFileSync(join(pathA, 'staged.txt'), 'nuevo en el index\n')
  git(pathA, 'add', 'staged.txt')
  writeFileSync(join(pathA, 'loose.txt'), 'no rastreado\n')
  snap = await snapshotOf(repoA)
  const tracked = snap.files.filter(file => !file.isUntracked && file.kind !== 'added').map(file => file.path)
  check('discard habilitado con cambios rastreados', evaluate(snap, 0, tracked.length).gates.discard.isEnabled, tracked.join(','))
  const discarded = await executeAction($, repoA, 'discard', { message: '', toggled: [], paths: tracked })
  snap = await snapshotOf(repoA)
  check('discard: README y b.txt vuelven a HEAD', discarded.isOk
    && readFileSync(join(pathA, 'README.md'), 'utf8') === readme && existsSync(join(pathA, 'b.txt')), discarded.text)
  check('discard: los archivos nuevos (no rastreado y añadido al index) se conservan', existsSync(join(pathA, 'loose.txt')) && existsSync(join(pathA, 'staged.txt'))
    && snap.files.every(file => file.kind === 'added'), snap.files.map(file => file.path).join(','))
  check('discard: copia de seguridad en git stash', git(pathA, 'stash', 'list').includes('gitflow: backup before discard'))
  // (caso real: staged.txt sigue en disco como no rastreado)
  const undone = await executeAction($, repoA, 'undo', { message: '', toggled: [], ...(discarded.undoSha ? { sha: discarded.undoSha } : {}) })
  check('undo: los cambios descartados vuelven', undone.isOk
    && readFileSync(join(pathA, 'README.md'), 'utf8') === 'editado sin commitear\n' && !existsSync(join(pathA, 'b.txt'))
    && existsSync(join(pathA, 'staged.txt')), undone.text)
  check('undo: la copia sigue en el stash (nunca se borra)', git(pathA, 'stash', 'list').includes('gitflow: backup before discard'))

  // ── 11. Discard parcial (↺ por archivo) con un renombrado y Undo: solo toca esas rutas ──
  git(pathA, 'mv', 'docs/new page.md', 'docs/moved.md')
  snap = await snapshotOf(repoA)
  const partial = await executeAction($, repoA, 'discard', { message: '', toggled: [], paths: ['README.md', 'docs/moved.md'] })
  check('discard parcial: README y el original del renombrado vuelven; b.txt sigue borrado', partial.isOk && Boolean(partial.undoSha)
    && readFileSync(join(pathA, 'README.md'), 'utf8') === readme && existsSync(join(pathA, 'docs/new page.md'))
    && existsSync(join(pathA, 'docs/moved.md')) && !existsSync(join(pathA, 'b.txt')), partial.text)
  const partialUndo = await executeAction($, repoA, 'undo', { message: '', toggled: [], ...(partial.undoSha ? { sha: partial.undoSha } : {}) })
  check('undo parcial: vuelven la edición y el renombrado, sin chocar con lo no descartado', partialUndo.isOk
    && readFileSync(join(pathA, 'README.md'), 'utf8') === 'editado sin commitear\n'
    && !existsSync(join(pathA, 'docs/new page.md')) && existsSync(join(pathA, 'docs/moved.md')) && !existsSync(join(pathA, 'b.txt')), partialUndo.text)
} catch (error) {
  failures++
  console.log(`FAIL  excepción: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  rmSync(base, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nTodos los escenarios pasan.' : `\n${failures} escenario(s) fallan.`)
process.exit(failures === 0 ? 0 : 1)
