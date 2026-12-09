// Compara lo guardado con el repositorio actual. Solo lecturas; nunca modifica nada.
import type { EngineInterface } from 'claude-code'
import type { Drift, HandoffMeta } from '../../types'
import { clip } from '../util'
import { runGit } from './run'
import type { GitState } from './snapshot'

const RANK = { fresh: 0, changed: 1, stale: 2 } as const
const MANY_COMMITS = 10

type Saved = Pick<HandoffMeta, 'git' | 'files'>

/** Líneas de `git diff --name-status -M` a notas legibles y su gravedad. */
export function describeNameStatus(output: string): { level: Drift['level']; notes: string[] } {
  let level: Drift['level'] = 'fresh'
  const notes: string[] = []
  for (const line of output.split('\n').filter(Boolean)) {
    const [status = '', first = '', second] = line.split('\t')
    const kind = status[0]
    if (kind === 'D') {
      level = 'stale'
      notes.push(`deleted: ${first}`)
    } else if (kind === 'R') {
      level = 'stale'
      notes.push(`renamed: ${first} → ${second ?? '?'}`)
    } else {
      if (level === 'fresh') level = 'changed'
      notes.push(`modified: ${first}`)
    }
  }
  return { level, notes }
}

export async function validateGit($: EngineInterface, cwd: string, saved: Saved, current: GitState | null): Promise<Drift> {
  if (!saved.git.head) return { level: 'fresh', notes: ['No Git state was recorded with this handoff.'] }
  if (!current) return { level: 'stale', notes: ['This folder is not inside a Git repository.'] }

  let level: Drift['level'] = 'fresh'
  const notes: string[] = []
  const raise = (to: Drift['level']) => {
    if (RANK[to] > RANK[level]) level = to
  }

  if (saved.git.branch !== current.branch) {
    raise('changed')
    notes.push(`branch: ${saved.git.branch ?? '(detached)'} → ${current.branch ?? '(detached)'}`)
  }

  const exists = await runGit($, cwd, ['cat-file', '-e', `${saved.git.head}^{commit}`])
  if (!exists.isOk) {
    raise('stale')
    notes.push(`commit ${saved.git.head.slice(0, 7)} no longer exists (rebase or force push)`)
    return { level, notes }
  }

  if (current.head && current.head !== saved.git.head) {
    const count = await runGit($, cwd, ['rev-list', '--count', `${saved.git.head}..HEAD`])
    const commits = count.isOk ? Number(count.stdout.trim()) : NaN
    if (Number.isFinite(commits) && commits > 0) {
      raise(commits >= MANY_COMMITS ? 'stale' : 'changed')
      notes.push(`${commits} new commit${commits === 1 ? '' : 's'} since ${saved.git.head.slice(0, 7)}`)
    } else {
      raise('changed')
      notes.push(`HEAD moved: ${saved.git.head.slice(0, 7)} → ${current.head.slice(0, 7)}`)
    }
  }

  if (saved.files.length > 0) {
    const diff = await runGit($, cwd, ['diff', '--name-status', '-M', saved.git.head, '--', ...saved.files])
    if (diff.isOk) {
      const files = describeNameStatus(diff.stdout)
      raise(files.level)
      notes.push(...files.notes.slice(0, 8))
      if (files.notes.length > 8) notes.push(`… +${files.notes.length - 8} more files`)
    }
  }

  const added = current.dirty.filter(path => !saved.git.dirty.includes(path))
  if (added.length > 0) {
    raise('changed')
    notes.push(`${added.length} new uncommitted file${added.length === 1 ? '' : 's'}: ${clip(added.slice(0, 3).join(', '), 80)}`)
  }

  return { level, notes: level === 'fresh' ? ['Repository matches the saved state.'] : notes }
}
