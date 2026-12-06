// Escritura y lectura de la auditoría en disco (<raíz>/activity.jsonl, rotado a activity.1.jsonl).
import type { EngineInterface } from 'claude-code'
import type { Envelope } from '../../types'
import { appendLines, MAX_ACTIVITY_BYTES, tailEntries } from '../domain/activity'
import { joinPath } from '../util'
import { readTail, updateFile } from './files'

export function activityPath(root: string): string {
  return joinPath(root, 'activity.jsonl')
}

/** Registra entradas con escritura condicional; rota el archivo al superar el tope. */
export async function recordActivity($: EngineInterface, root: string, entries: readonly Envelope[]): Promise<void> {
  if (entries.length === 0) return
  const path = activityPath(root)
  let mustRotate = false
  await updateFile($, path, current => {
    const next = appendLines(current, entries)
    mustRotate = next.mustRotate
    // Si hay que rotar, se escribe primero el contenido actual intacto; la rotación va después.
    return next.mustRotate ? current ?? '' : next.text
  })
  if (!mustRotate) return
  const rotated = joinPath(root, 'activity.1.jsonl')
  try {
    if (await $.fs.exists(rotated)) await $.fs.remove(rotated)
    await $.fs.rename(path, rotated)
  } catch {
    // Otra sesión pudo rotar a la vez: se anexa igualmente.
  }
  await updateFile($, path, current => appendLines(current, entries).text)
}

/** Últimas `limit` entradas (lee solo la cola del archivo). */
export async function readActivity($: EngineInterface, root: string, limit: number): Promise<Envelope[]> {
  const window = Math.min(MAX_ACTIVITY_BYTES, Math.max(64 * 1024, limit * 600))
  const path = activityPath(root)
  let size = 0
  try {
    size = (await $.fs.stat(path)).size
  } catch {
    return []
  }
  const text = await readTail($, path, window)
  return text === null ? [] : tailEntries(text, limit, size > window)
}
