// Reglas puras: qué acción recomendar y cuáles habilitar según el estado del repositorio.
import type { GitAction, RepoSnapshot } from '../../types'
import { countKinds } from '../git/parse'

export type Gate = { isEnabled: true; hint: string } | { isEnabled: false; reason: string }

export type Banner = { tone: 'info' | 'success' | 'warning' | 'error'; text: string }

export type Plan = {
  recommended: GitAction | null
  gates: Record<GitAction, Gate>
  banner: Banner | null
}

const enabled = (hint: string): Gate => ({ isEnabled: true, hint })
const disabled = (reason: string): Gate => ({ isEnabled: false, reason })

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Motivo que bloquea todas las acciones, o null. */
function blocker(s: RepoSnapshot): string | null {
  if (s.inProgress) return `A ${s.inProgress} is in progress: finish or abort it in your editor first`
  const { conflicts } = countKinds(s.files)
  if (conflicts > 0) return `${plural(conflicts, 'file')} in conflict: resolve and stage them first`
  return null
}

/**
 * @param selectedCount archivos seleccionados para commit
 * @param discardCount archivos rastreados que un discard restauraría (0: Discard deshabilitado)
 */
export function evaluate(s: RepoSnapshot, selectedCount: number, discardCount = 0): Plan {
  const block = blocker(s)
  if (block) {
    const gate = disabled(block)
    return {
      recommended: null,
      gates: { pull: gate, commit: gate, push: gate, publish: gate, commitPush: gate, discard: gate, undo: gate },
      banner: { tone: 'error', text: block },
    }
  }

  const hasChanges = s.files.length > 0
  const isDiverged = s.ahead > 0 && s.behind > 0
  const target = s.upstream ?? (s.remote && s.branch ? `${s.remote}/${s.branch}` : 'remote')

  const commit = !hasChanges
    ? disabled('Working tree clean: nothing to commit')
    : selectedCount === 0
      ? disabled('No files selected: pick files in View diff')
      : enabled(`Commit ${plural(selectedCount, 'file')} locally on ${s.branch ?? 'detached HEAD'}`)

  let pull: Gate
  let push: Gate
  let publish: Gate
  if (s.isDetached) {
    pull = push = publish = disabled('Detached HEAD: check out a branch to sync')
  } else if (!s.upstream) {
    pull = disabled('Branch has no upstream: publish it first')
    push = disabled('Branch has no upstream: use Publish')
    publish = s.remote
      ? enabled(`Publish ${s.branch} to ${s.remote} and track it`)
      : disabled('No remote configured')
  } else {
    publish = disabled('Branch already tracks an upstream')
    pull = s.behind === 0
      ? disabled('No incoming commits')
      : isDiverged
        ? disabled('Branches diverged: fast-forward impossible, rebase or merge manually')
        : enabled(`Fast-forward ${plural(s.behind, 'incoming commit')} from ${target}`)
    push = s.behind > 0
      ? disabled(`${plural(s.behind, 'incoming commit')} pending: pull first`)
      : s.ahead === 0
        ? disabled('No outgoing commits')
        : enabled(`Push ${plural(s.ahead, 'commit')} to ${target}`)
  }

  const commitPush = !commit.isEnabled
    ? commit
    : s.isDetached
      ? disabled('Detached HEAD: check out a branch to sync')
      : !s.upstream
        ? disabled('Branch has no upstream: Commit, then Publish')
        : s.behind > 0
          ? disabled(`${plural(s.behind, 'incoming commit')} pending: pull first`)
          : enabled(`Commit ${plural(selectedCount, 'file')} and push to ${target}`)

  const hasTracked = s.files.some(file => !file.isUntracked && file.kind !== 'added')
  // Discard nunca es la acción recomendada: solo se ofrece.
  const discard = discardCount > 0
    ? enabled(`Discard ${plural(discardCount, 'file')} back to HEAD (backup kept in git stash)`)
    : disabled(hasTracked ? 'No tracked files selected' : 'No changes to discard (new files are never removed)')
  const undo = enabled('Re-apply the backup stored before the last discard')

  const gates = { pull, commit, push, publish, commitPush, discard, undo }

  const recommended: GitAction | null = pull.isEnabled
    ? 'pull'
    : commitPush.isEnabled
      ? 'commitPush'
      : commit.isEnabled
        ? 'commit'
        : push.isEnabled
          ? 'push'
          : publish.isEnabled
            ? 'publish'
            : null

  let banner: Banner | null = null
  if (isDiverged) {
    banner = { tone: 'warning', text: `Branches diverged (↑${s.ahead} ↓${s.behind}). Rebase or merge manually; GitFlow will not force anything.` }
  } else if (s.isDetached) {
    banner = { tone: 'warning', text: 'Detached HEAD. Commits here are easy to lose: check out a branch.' }
  } else if (s.behind > 0) {
    banner = { tone: 'info', text: hasChanges ? 'Remote changes available. Pull before pushing your work.' : 'Remote changes available. Pull recommended.' }
  } else if (!s.upstream && s.remote) {
    banner = { tone: 'info', text: `Local branch not published on ${s.remote} yet.` }
  }

  return { recommended, gates, banner }
}

/** Etiqueta del botón y su hotkey. */
export const ACTION_LABELS: Record<GitAction, { label: string; hotkey: string }> = {
  pull: { label: '↓ Pull', hotkey: 'p' },
  commit: { label: 'Commit', hotkey: 'c' },
  push: { label: '↑ Push', hotkey: 'u' },
  publish: { label: '↑ Publish', hotkey: 'u' },
  commitPush: { label: 'Commit & Push', hotkey: 'a' },
  discard: { label: '↺ Discard', hotkey: 'x' },
  undo: { label: '↶ Undo', hotkey: 'z' },
}
