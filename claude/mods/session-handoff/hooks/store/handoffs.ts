// Persistencia: un archivo .md por handoff en <config de Claude>/handoffs/<proyecto>/.
// Fuera del repositorio, sin rutas fijas del dispositivo y editable a mano.
import type { EngineInterface } from 'claude-code'
import type { Handoff, HandoffMeta, HandoffRow } from '../../types'
import { slug } from '../util'
import { parseFile, renderFile } from './format'

export const CHECKPOINT_ID = 'checkpoint'

/** Carpeta base: CLAUDE_CONFIG_DIR, o ~/.claude. Rechaza si no hay dónde guardar fuera del proyecto. */
async function baseDir($: EngineInterface): Promise<string> {
  const custom = await $.env.get('CLAUDE_CONFIG_DIR')
  if (custom) return `${custom}/handoffs`
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  if (!home) throw new Error('Cannot resolve the home folder to store handoffs')
  return `${home}/.claude/handoffs`
}

async function projectDir($: EngineInterface, projectKey: string): Promise<string> {
  return `${await baseDir($)}/${projectKey}`
}

async function fileOf($: EngineInterface, projectKey: string, id: string): Promise<string> {
  return `${await projectDir($, projectKey)}/${id}.md`
}

/** Ruta relativa y legible del archivo (sin la carpeta del usuario), para mostrarla en avisos. */
export function handoffLabel(projectKey: string, id: string): string {
  return `handoffs/${projectKey}/${id}.md`
}

/** Comprueba en disco que el archivo existe tras escribirlo. */
export async function handoffExists($: EngineInterface, projectKey: string, id: string): Promise<boolean> {
  try {
    return await $.fs.exists(await fileOf($, projectKey, id))
  } catch {
    return false
  }
}

export function toRow(meta: HandoffMeta): HandoffRow {
  return {
    id: meta.id,
    name: meta.name,
    status: meta.status,
    updatedAt: meta.updatedAt,
    branch: meta.git.branch,
    head: meta.git.head,
    sessionId: meta.sessionId,
  }
}

export async function readHandoff($: EngineInterface, projectKey: string, id: string): Promise<Handoff | null> {
  try {
    const handoff = parseFile(await $.fs.read(await fileOf($, projectKey, id)))
    // Aislamiento: un archivo copiado a otra carpeta de proyecto no se acepta.
    return handoff && handoff.meta.project.key === projectKey ? handoff : null
  } catch {
    return null
  }
}

/** Metadatos de todos los handoffs del proyecto, el más reciente primero. */
export async function listHandoffs($: EngineInterface, projectKey: string): Promise<HandoffMeta[]> {
  let entries: Awaited<ReturnType<EngineInterface['fs']['list']>> = []
  try {
    entries = await $.fs.list(await projectDir($, projectKey))
  } catch {
    return []
  }
  const metas: HandoffMeta[] = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.md')) continue
    const handoff = await readHandoff($, projectKey, entry.name.slice(0, -3))
    if (handoff) metas.push(handoff.meta)
  }
  return metas.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Id libre a partir del nombre: «auth-refactor», «auth-refactor-2», … */
export async function freeId($: EngineInterface, projectKey: string, name: string): Promise<string> {
  const base = slug(name) === CHECKPOINT_ID ? 'handoff' : slug(name)
  const taken = new Set((await listHandoffs($, projectKey)).map(meta => meta.id))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
  }
}

/** Escribe el handoff y poda los más antiguos por encima del tope (el checkpoint no cuenta). */
export async function writeHandoff($: EngineInterface, handoff: Handoff, maxPerProject: number): Promise<void> {
  const { project, id } = handoff.meta
  await $.fs.write(await fileOf($, project.key, id), renderFile(handoff))
  if (handoff.meta.status === 'checkpoint') return
  const saved = (await listHandoffs($, project.key)).filter(meta => meta.status !== 'checkpoint')
  for (const old of saved.slice(Math.max(1, maxPerProject))) {
    await deleteHandoff($, project.key, old.id)
  }
}

export async function deleteHandoff($: EngineInterface, projectKey: string, id: string): Promise<void> {
  try {
    await $.fs.remove(await fileOf($, projectKey, id))
  } catch {
    // Ya no existe: el resultado buscado es el mismo.
  }
}
