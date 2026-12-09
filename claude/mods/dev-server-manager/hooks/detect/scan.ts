// Recorrido del proyecto: lista carpetas hasta profundidad 2, aplica las reglas y arma las propuestas.
import type { Candidate, ProjectConfig, ServiceConfig, Unresolved } from '../../types'
import { baseName, joinPath, slug } from '../util'
import { fingerprintOf, staleReason } from './fingerprint'
import { detectDir, hasWorkspaces, type DirInfo } from './rules'

/** Parte del motor que usa el escáner; permite probarlo con un sistema de archivos simulado. */
export type FsPort = {
  list: (dir: string) => Promise<Array<{ name: string; kind: 'file' | 'dir' | 'other' }>>
  read: (path: string) => Promise<string>
}

const MAX_DEPTH = 2
const IGNORED = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor', 'bin', 'obj', 'tmp', 'temp',
  '__pycache__', 'venv', 'env', 'site-packages', 'logs',
])

export type ScanResult = {
  candidates: Candidate[]
  unresolved: Unresolved[]
  /** Huella de cada manifiesto que justifica un servicio. */
  watched: Record<string, string>
}

async function readOrNull(fs: FsPort, path: string): Promise<string | null> {
  try {
    return await fs.read(path)
  } catch {
    return null
  }
}

async function listDirs(fs: FsPort, root: string, dir: string, depth: number, out: Array<{ dir: string; names: Set<string> }>): Promise<void> {
  let entries: Awaited<ReturnType<FsPort['list']>>
  try {
    entries = await fs.list(joinPath(root, dir))
  } catch {
    return
  }
  out.push({ dir, names: new Set(entries.map(entry => entry.name)) })
  if (depth >= MAX_DEPTH) return
  for (const entry of entries) {
    if (entry.kind !== 'dir' || entry.name.startsWith('.') || IGNORED.has(entry.name)) continue
    await listDirs(fs, root, dir === '.' ? entry.name : `${dir}/${entry.name}`, depth + 1, out)
  }
}

/** Ids únicos y estables: `<carpeta>-<tecnología>`, con sufijo numérico si aún chocan. */
function assignIds(candidates: Candidate[]): void {
  const used = new Set<string>()
  for (const candidate of candidates) {
    const stem = slug(candidate.cwd === '.' ? candidate.tech : `${candidate.cwd}-${candidate.tech}`)
    let id = stem
    for (let n = 2; used.has(id); n++) id = `${stem}-${n}`
    used.add(id)
    candidate.id = id
  }
}

/** Evita dos servicios con el mismo nombre en el panel: añade la tecnología al repetido. */
function disambiguateNames(candidates: Candidate[]): void {
  const count = new Map<string, number>()
  for (const candidate of candidates) count.set(candidate.name, (count.get(candidate.name) ?? 0) + 1)
  for (const candidate of candidates) {
    if ((count.get(candidate.name) ?? 0) > 1) candidate.name = `${candidate.name} (${candidate.tech})`
  }
}

export async function scanProject(fs: FsPort, root: string, isWindows: boolean): Promise<ScanResult> {
  const dirs: Array<{ dir: string; names: Set<string> }> = []
  await listDirs(fs, root, '.', 0, dirs)
  const rootNames = dirs.find(item => item.dir === '.')?.names ?? new Set<string>()

  const candidates: Candidate[] = []
  const unresolved: Unresolved[] = []
  for (const { dir, names } of dirs) {
    const info: DirInfo = {
      dir,
      files: names,
      rootFiles: rootNames,
      isWindows,
      read: relative => readOrNull(fs, joinPath(joinPath(root, dir), relative)),
    }
    const result = await detectDir(info)
    candidates.push(...result.candidates)
    if (result.unresolved) unresolved.push(result.unresolved)
  }

  // Raíz de un monorepo con workspaces: orquesta paquetes, no es un servicio propio.
  const isWorkspaceRoot = hasWorkspaces(await readOrNull(fs, joinPath(root, 'package.json')))
  const filtered = isWorkspaceRoot && candidates.some(item => item.cwd !== '.') ? candidates.filter(item => item.cwd !== '.') : candidates

  assignIds(filtered)
  disambiguateNames(filtered)

  const watched: Record<string, string> = {}
  for (const candidate of filtered) {
    const text = await readOrNull(fs, joinPath(root, candidate.source))
    if (text !== null) watched[candidate.source] = fingerprintOf(candidate.source, text)
  }
  // Una carpeta cuyo manifiesto sí justificó un servicio no es una incógnita.
  const solved = new Set(filtered.map(item => item.cwd))
  return { candidates: filtered, unresolved: unresolved.filter(item => !solved.has(item.dir)), watched }
}

/** Relee los manifiestos vigilados de un proyecto confirmado y devuelve el motivo de invalidación, si lo hay. */
export async function checkStale(fs: FsPort, config: ProjectConfig): Promise<string | null> {
  const current: Record<string, string | null> = {}
  for (const path of Object.keys(config.watched)) {
    const text = await readOrNull(fs, joinPath(config.root, path))
    current[path] = text === null ? null : fingerprintOf(path, text)
  }
  return staleReason(config.watched, current)
}

/** Nombre mostrado del proyecto: la carpeta raíz. */
export function projectName(root: string): string {
  return baseName(root)
}

export function toConfig(candidate: Candidate): ServiceConfig {
  const { alternatives: _alternatives, scriptBody: _scriptBody, isIncluded: _isIncluded, ...service } = candidate
  return service
}
