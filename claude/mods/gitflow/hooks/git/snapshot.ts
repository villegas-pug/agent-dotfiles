// Lectura del repositorio: detección, hooks presentes y fotografía del estado.
import type { EngineInterface } from 'claude-code'
import type { InProgress, RepoSnapshot } from '../../types'
import { baseName, hashText } from '../util'
import { parseStatusV2, remoteOf } from './parse'
import { runGit } from './run'

/** Datos estables del repositorio, leídos una vez por sesión (o tras un fetch). */
export type RepoContext = {
  root: string
  gitDir: string
  name: string
  remotes: string[]
  hookSource: string | null
}

const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}/${name}`

async function findRoot($: EngineInterface, cwd: string): Promise<string | null> {
  try {
    const copy = await $.vcs.detect({ path: cwd })
    if (copy && copy.vcs === 'git') return copy.root
    if (copy) return null
  } catch {
    // Sin respuesta de vcs.detect: se pregunta a git directamente.
  }
  const result = await runGit($, cwd, ['rev-parse', '--show-toplevel'], { isReadOnly: true })
  return result.isOk ? result.stdout.trim() || null : null
}

/** Origen de hooks que $.process.run no ejecutará, o null si no hay. */
export async function detectHooks($: EngineInterface, root: string, gitDir: string): Promise<string | null> {
  const hooksPath = await runGit($, root, ['config', '--get', 'core.hooksPath'], { isReadOnly: true })
  if (hooksPath.isOk && hooksPath.stdout.trim()) return `core.hooksPath (${hooksPath.stdout.trim()})`
  try {
    if (await $.fs.exists(join(root, '.husky'))) return '.husky'
    const dir = join(gitDir, 'hooks')
    if (await $.fs.exists(dir)) {
      const entries = await $.fs.list(dir)
      const active = entries.find(entry => entry.kind === 'file' && !entry.name.endsWith('.sample'))
      if (active) return `.git/hooks/${active.name}`
    }
  } catch {
    // Sin acceso al sistema de archivos: no se puede afirmar que haya hooks.
  }
  return null
}

export async function detectRepo($: EngineInterface, cwd: string): Promise<RepoContext | null> {
  const root = await findRoot($, cwd)
  if (!root) return null
  const gitDir = await runGit($, root, ['rev-parse', '--absolute-git-dir'], { isReadOnly: true })
  if (!gitDir.isOk) return null
  const remotes = await runGit($, root, ['remote'], { isReadOnly: true })
  const dir = gitDir.stdout.trim()
  return {
    root,
    gitDir: dir,
    name: baseName(root),
    remotes: remotes.isOk ? remotes.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [],
    hookSource: await detectHooks($, root, dir),
  }
}

const IN_PROGRESS: readonly [string, Exclude<InProgress, null>][] = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
]

async function readInProgress($: EngineInterface, gitDir: string): Promise<InProgress> {
  for (const [marker, kind] of IN_PROGRESS) {
    try {
      if (await $.fs.exists(join(gitDir, marker))) return kind
    } catch {
      return null
    }
  }
  return null
}

export function preferredRemote(upstream: string | null, remotes: readonly string[]): string | null {
  return remoteOf(upstream) ?? (remotes.includes('origin') ? 'origin' : remotes[0] ?? null)
}

/** Fotografía actual; null si el repositorio ya no responde. */
export async function readSnapshot($: EngineInterface, repo: RepoContext): Promise<RepoSnapshot | null> {
  const status = await runGit(
    $,
    repo.root,
    ['-c', 'core.quotepath=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
    { isReadOnly: true },
  )
  if (!status.isOk) return null
  const parsed = parseStatusV2(status.stdout)
  const body: Omit<RepoSnapshot, 'hash'> = {
    root: repo.root,
    name: repo.name,
    branch: parsed.branch,
    isDetached: parsed.isDetached,
    upstream: parsed.upstream,
    remote: preferredRemote(parsed.upstream, repo.remotes),
    ahead: parsed.ahead,
    behind: parsed.behind,
    files: parsed.files,
    inProgress: await readInProgress($, repo.gitDir),
    hookSource: repo.hookSource,
  }
  return { ...body, hash: hashText(JSON.stringify(body)) }
}
