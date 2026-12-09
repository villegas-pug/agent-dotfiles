// Estado Git mínimo para registrar y comparar: raíz, rama, HEAD y archivos con cambios.
import type { EngineInterface } from 'claude-code'
import type { GitRef } from '../../types'
import { runGit } from './run'

export type GitState = GitRef & { root: string }

/** Rutas de `git status --porcelain -z` (omite la ruta original de renombrados y copias). */
export function parsePorcelainZ(output: string): string[] {
  const entries = output.split('\0').filter(Boolean)
  const paths: string[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? ''
    const code = entry.slice(0, 2)
    paths.push(entry.slice(3))
    if (code.includes('R') || code.includes('C')) i++
  }
  return paths
}

/** null si la carpeta no está en un repositorio. */
export async function readGitState($: EngineInterface, cwd: string): Promise<GitState | null> {
  const top = await runGit($, cwd, ['rev-parse', '--show-toplevel'])
  if (!top.isOk) return null
  const [head, branch, status] = await Promise.all([
    runGit($, cwd, ['rev-parse', 'HEAD']),
    runGit($, cwd, ['symbolic-ref', '--short', '-q', 'HEAD']),
    runGit($, cwd, ['status', '--porcelain', '-z', '--untracked-files=normal']),
  ])
  return {
    root: top.stdout.trim(),
    head: head.isOk ? head.stdout.trim() || null : null,
    branch: branch.isOk ? branch.stdout.trim() || null : null,
    dirty: status.isOk ? parsePorcelainZ(status.stdout) : [],
  }
}
