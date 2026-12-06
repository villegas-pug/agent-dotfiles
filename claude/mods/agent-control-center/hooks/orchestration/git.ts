// Consultas Git de solo lectura y creación de worktrees aislados (el motor ejecuta Git sin hooks).
import type { EngineInterface } from 'claude-code'
import { runTool } from '../sources/proc'
import type { AgentSpec, GitInfo } from './model'
import { join, relativeTo, samePath } from './paths'

const ENV = { GIT_OPTIONAL_LOCKS: '0' }

/** Información Git de `cwd`, o null si no hay Git o no es un repositorio. */
export async function gitInfo($: EngineInterface, cwd: string): Promise<GitInfo | null> {
  const top = await runTool($, ['git', 'rev-parse', '--show-toplevel', '--absolute-git-dir'], cwd, 12_000, ENV)
  if (!top?.isOk) return null
  const [root, gitDir] = top.stdout.split(/\r?\n/)
  if (!root || !gitDir) return null
  const head = await runTool($, ['git', 'rev-parse', '--verify', 'HEAD'], root, 12_000, ENV)
  const branch = await runTool($, ['git', 'branch', '--show-current'], root, 12_000, ENV)
  const status = await runTool($, ['git', 'status', '--porcelain=v1', '--untracked-files=normal'], root, 12_000, ENV)
  if (!status?.isOk || !branch?.isOk) throw new Error('No se pudo verificar el estado de Git.')
  return {
    root: root.replace(/\//g, root.match(/^[A-Za-z]:/) ? '\\' : '/'),
    git_dir: gitDir,
    head: head?.isOk ? head.stdout.trim() : null,
    branch: branch.stdout.trim() || null,
    dirty: status.stdout.trim() !== '',
  }
}

export async function gitObjectType($: EngineInterface, root: string, object: string): Promise<string | null> {
  const result = await runTool($, ['git', 'cat-file', '-t', object], root, 12_000, ENV)
  return result?.isOk ? result.stdout.trim() : null
}

/** Crea el worktree del agente desde el HEAD confirmado y devuelve su directorio de trabajo. */
export async function prepareWorktree($: EngineInterface, runDir: string, spec: AgentSpec): Promise<string> {
  if (spec.isolation === 'shared') return spec.cwd
  const original = spec.git
  if (!original?.head) throw new Error('Falta información Git.')
  const current = await gitInfo($, spec.cwd)
  if (!current || current.head !== original.head || current.dirty !== original.dirty || !samePath(current.root, original.root)) {
    throw new Error(`${spec.name}: Git cambió después de confirmar. El worktree no se creó.`)
  }
  const target = join(runDir, `worktrees/${spec.name}`)
  const result = await runTool($, ['git', 'worktree', 'add', '--detach', '--', target, original.head], original.root, 45_000, ENV)
  if (!result?.isOk) throw new Error(`${spec.name}: Git no confirmó la creación del worktree.`)
  const relative = relativeTo(spec.cwd, original.root) ?? ''
  return relative ? join(target, relative) : target
}
