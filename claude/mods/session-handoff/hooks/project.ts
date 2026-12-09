// Identidad del proyecto: aísla los handoffs por repositorio sin guardar rutas ni credenciales.
import type { EngineInterface } from 'claude-code'
import { baseName, hashText, slug } from './util'

export type Project = { key: string; label: string }

/** Reduce una URL remota a host/ruta: sin protocolo, credenciales ni sufijo .git. */
export function normalizeRemote(remote: string): string {
  return remote
    .trim()
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/^([^/:]+):(?!\d+\/)/, '$1/')
    .replace(/\.git\/?$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/** Clave estable: remoto normalizado → raíz del repositorio → raíz de la sesión. */
export function projectOf(input: { remote: string | null; root: string; name: string | null }): Project {
  const basis = input.remote ? normalizeRemote(input.remote) : input.root.replace(/\\/g, '/').toLowerCase()
  const label = input.name?.split('/').pop() || baseName(input.root)
  return { key: `${slug(label, 'project')}-${hashText(basis)}`, label }
}

export async function resolveProject($: EngineInterface): Promise<Project> {
  let repo: Awaited<ReturnType<EngineInterface['session']['repo']>> = null
  try {
    repo = await $.session.repo()
  } catch {
    // Sin repositorio detectable: se usa la raíz de la sesión.
  }
  const root = repo?.root ?? (await $.session.root())
  return projectOf({ remote: repo?.remote ?? null, root, name: repo?.name ?? null })
}
