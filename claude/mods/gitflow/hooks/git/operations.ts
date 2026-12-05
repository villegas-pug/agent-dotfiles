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
} as const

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
  input: { message: string; toggled: readonly string[] },
): Promise<OpResult> {
  const fresh = await readSnapshot($, repo)
  if (!fresh) return { isOk: false, text: 'Repository not readable' }
  const files = selectedFiles(fresh, input.toggled)
  const gate = evaluate(fresh, files.length).gates[action]
  if (!gate.isEnabled) return { isOk: false, text: `Cancelled: ${gate.reason}` }

  switch (action) {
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
