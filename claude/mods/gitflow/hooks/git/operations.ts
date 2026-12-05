// Operaciones que modifican el repositorio. Cada una revalida el estado justo antes de ejecutarse
// y nunca usa flags destructivos (--force, reset --hard, clean, checkout --).
import type { EngineInterface } from 'claude-code'
import type { FileChange, GitAction, RepoSnapshot } from '../../types'
import { evaluate } from '../domain/recommend'
import { isSelected } from '../domain/sensitive'
import { upstreamBranchOf } from './parse'
import { runGit } from './run'
import { readSnapshot, type RepoContext } from './snapshot'

export type OpResult = { isOk: boolean; text: string }

const NETWORK_TIMEOUT = 90_000

export function selectedFiles(snapshot: RepoSnapshot, toggled: readonly string[]): FileChange[] {
  return snapshot.files.filter(file => isSelected(file.path, toggled))
}

/** Rutas que el commit debe incluir: en un renombrado también la ruta original. */
export function commitPathspecs(files: readonly FileChange[]): string[] {
  return files.flatMap(file => (file.origPath ? [file.path, file.origPath] : [file.path]))
}

/** argv de cada operación, separado de la ejecución para poder verificarlo en tests. */
export const commands = {
  pull: () => ['pull', '--ff-only', '--no-rebase', '--no-autostash'],
  addUntracked: () => ['add', '--pathspec-from-file=-', '--pathspec-file-nul'],
  commit: (message: string) => ['commit', '--only', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'],
  push: (remote: string, branch: string) => ['push', remote, `HEAD:refs/heads/${branch}`],
  publish: (remote: string) => ['push', '-u', remote, 'HEAD'],
  fetch: () => ['fetch', '--quiet'],
  // Discard reversible: `stash push` con pathspec guarda y revierte a HEAD solo esas rutas, en un paso.
  discard: (label: string) => ['stash', 'push', '-m', label, '--pathspec-from-file=-', '--pathspec-file-nul'],
  unstage: () => ['restore', '--staged', '--pathspec-from-file=-', '--pathspec-file-nul'],
  lastStash: () => ['stash', 'list', '-n', '1', '--format=%H %gs'],
  undo: (sha: string) => ['stash', 'apply', sha],
} as const

/**
 * Archivos que un discard restauraría: los indicados o, sin rutas, la selección. Los archivos nuevos
 * (no rastreados o añadidos al index) nunca se tocan, como en `git restore`.
 */
export function discardTargets(
  snapshot: RepoSnapshot,
  toggled: readonly string[],
  paths?: readonly string[],
): FileChange[] {
  const tracked = snapshot.files.filter(file => !file.isUntracked && file.kind !== 'conflict' && file.kind !== 'added')
  return paths
    ? tracked.filter(file => paths.includes(file.path))
    : tracked.filter(file => isSelected(file.path, toggled))
}

/**
 * Como `git restore` sobre esas rutas pero reversible: `git stash push -- <rutas>` guarda su estado
 * en el stash y las devuelve a HEAD en un solo paso, así Undo (`stash apply`) solo toca esas rutas.
 * Los archivos nuevos no se tocan: nunca se borra del disco contenido que HEAD no tenga.
 */
async function discard(
  $: EngineInterface,
  repo: RepoContext,
  files: readonly FileChange[],
  now: number,
): Promise<OpResult & { undoSha?: string }> {
  const label = `gitflow: backup before discard ${new Date(now).toISOString()}`
  // Un renombrado en el index se separa primero (solo el index, sin tocar archivos): el original
  // queda como borrado, que el stash sí acepta, y el destino como archivo nuevo, que se conserva.
  const renamed = files.flatMap(file => (file.origPath ? [file.path, file.origPath] : []))
  if (renamed.length > 0) {
    const split = await runGit($, repo.root, commands.unstage(), { stdin: renamed.join('\0') })
    if (!split.isOk) return { isOk: false, text: `Cancelled: ${split.message}` }
  }
  const paths = files.map(file => file.origPath ?? file.path)
  const done = await runGit($, repo.root, commands.discard(label), { stdin: paths.join('\0'), timeoutMs: 60_000 })
  if (!done.isOk) return { isOk: false, text: `Cancelled: ${done.message}` }

  // La entrada recién creada debe ser la nuestra; si no, no se ofrece Undo sobre otra.
  const last = await runGit($, repo.root, commands.lastStash(), { isReadOnly: true })
  const [sha = '', ...subject] = last.stdout.trim().split(' ')
  if (!last.isOk || !/^[0-9a-f]{7,64}$/.test(sha) || !subject.join(' ').endsWith(label)) {
    return { isOk: true, text: `Discarded ${files.length} file${files.length === 1 ? '' : 's'} · backup "${label}" in git stash` }
  }
  const n = files.length
  return { isOk: true, text: `Discarded ${n} file${n === 1 ? '' : 's'} · backup ${sha.slice(0, 7)} in git stash`, undoSha: sha }
}

async function commit(
  $: EngineInterface,
  repo: RepoContext,
  files: readonly FileChange[],
  message: string,
): Promise<OpResult> {
  const text = message.trim()
  if (!text) return { isOk: false, text: 'Commit message is empty' }

  const untracked = files.filter(file => file.isUntracked).map(file => file.path)
  if (untracked.length > 0) {
    // Sin -f: un archivo ignorado nunca entra.
    const added = await runGit($, repo.root, commands.addUntracked(), { stdin: untracked.join('\0') })
    if (!added.isOk) return { isOk: false, text: added.message }
  }

  const done = await runGit($, repo.root, commands.commit(text), {
    stdin: commitPathspecs(files).join('\0'),
    timeoutMs: 60_000,
  })
  if (!done.isOk) return { isOk: false, text: done.message }

  const sha = await runGit($, repo.root, ['rev-parse', '--short', 'HEAD'], { isReadOnly: true })
  const subject = text.split('\n')[0] ?? text
  return { isOk: true, text: `Committed ${sha.isOk ? sha.stdout.trim() : ''} ${subject}`.replace(/\s+/g, ' ') }
}

async function push(
  $: EngineInterface,
  repo: RepoContext,
  snapshot: RepoSnapshot,
  action: 'push' | 'publish',
): Promise<OpResult> {
  const remote = snapshot.remote
  if (!remote) return { isOk: false, text: 'No remote configured' }
  if (action === 'publish') {
    const done = await runGit($, repo.root, commands.publish(remote), { timeoutMs: NETWORK_TIMEOUT })
    return done.isOk
      ? { isOk: true, text: `Published ${snapshot.branch} to ${remote}` }
      : { isOk: false, text: done.message }
  }
  const branch = upstreamBranchOf(snapshot.upstream)
  if (!branch) return { isOk: false, text: 'Branch has no upstream: publish it first' }
  const done = await runGit($, repo.root, commands.push(remote, branch), { timeoutMs: NETWORK_TIMEOUT })
  return done.isOk
    ? { isOk: true, text: `Pushed to ${snapshot.upstream}` }
    : { isOk: false, text: done.message }
}

/** Revalida el estado y ejecuta la acción; nunca se llama sin la confirmación del usuario. */
export async function executeAction(
  $: EngineInterface,
  repo: RepoContext,
  action: GitAction,
  input: { message: string; toggled: readonly string[]; paths?: readonly string[]; sha?: string; now?: number },
): Promise<OpResult & { undoSha?: string }> {
  const fresh = await readSnapshot($, repo)
  if (!fresh) return { isOk: false, text: 'Repository not readable' }
  const files = selectedFiles(fresh, input.toggled)
  const targets = action === 'discard' ? discardTargets(fresh, input.toggled, input.paths) : []
  const gate = evaluate(fresh, files.length, targets.length).gates[action]
  if (!gate.isEnabled) return { isOk: false, text: `Cancelled: ${gate.reason}` }

  switch (action) {
    case 'discard':
      // Solo lo que el usuario vio al confirmar: si algo cambió desde entonces, no se adivina.
      if (input.paths && targets.length !== input.paths.length) {
        return { isOk: false, text: 'Cancelled: the files changed since you confirmed. Review and try again' }
      }
      return discard($, repo, targets, input.now ?? Date.now())
    case 'undo': {
      if (!input.sha) return { isOk: false, text: 'Nothing to undo' }
      const done = await runGit($, repo.root, commands.undo(input.sha), { timeoutMs: 60_000 })
      return done.isOk
        ? { isOk: true, text: `Restored the changes from backup ${input.sha.slice(0, 7)}` }
        : { isOk: false, text: `${done.message} (backup ${input.sha.slice(0, 7)} is still in git stash)` }
    }
    case 'pull': {
      const done = await runGit($, repo.root, commands.pull(), { timeoutMs: NETWORK_TIMEOUT })
      return done.isOk
        ? { isOk: true, text: `Pulled ${fresh.behind} commit${fresh.behind === 1 ? '' : 's'} (fast-forward)` }
        : { isOk: false, text: done.message }
    }
    case 'commit':
      return commit($, repo, files, input.message)
    case 'push':
    case 'publish':
      return push($, repo, fresh, action)
    case 'commitPush': {
      const committed = await commit($, repo, files, input.message)
      if (!committed.isOk) return committed
      const after = await readSnapshot($, repo)
      if (!after) return { isOk: false, text: `${committed.text}; push skipped: repository not readable` }
      const pushGate = evaluate(after, 0).gates.push
      if (!pushGate.isEnabled) return { isOk: false, text: `${committed.text}; push skipped: ${pushGate.reason}` }
      const pushed = await push($, repo, after, 'push')
      return pushed.isOk
        ? { isOk: true, text: `${committed.text} · ${pushed.text}` }
        : { isOk: false, text: `${committed.text}; push failed: ${pushed.text}` }
    }
  }
}

/** git fetch: solo actualiza referencias remotas, nunca el working tree. */
export async function fetchRemote($: EngineInterface, repo: RepoContext) {
  return runGit($, repo.root, commands.fetch(), { timeoutMs: 30_000 })
}
