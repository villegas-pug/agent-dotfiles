// Planes de los agentes (puro): bloques delimitados, versiones, revisiones, exportación y diff.
// Aprobar un plan solo registra la decisión: nunca cambia modo ni permisos del agente.
import type { PlanDoc, PlanStatus } from '../../types'

export const BEGIN = 'ACC-PLAN-BEGIN'
export const END = 'ACC-PLAN-END'

export const STATUS_LABEL: Record<PlanStatus, string> = { pending: 'ready', approved: 'approved', changes: 'changes', rejected: 'rejected' }

/**
 * Último bloque delimitado por líneas que contienen solo los marcadores. Exigir líneas completas
 * evita confundir el eco del encargo (que menciona ambos marcadores) con un plan.
 */
export function markedBlock(text: string): string | null {
  const lines = text.split('\n')
  let end = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if ((lines[i] ?? '').trim() === END) {
      end = i
      break
    }
  }
  if (end < 0) return null
  let begin = -1
  for (let i = end - 1; i >= 0; i--) {
    if ((lines[i] ?? '').trim() === BEGIN) {
      begin = i
      break
    }
  }
  if (begin < 0) return null
  const body = lines.slice(begin + 1, end).join('\n').trim()
  return body || null
}

/** Planes de `ExitPlanMode` en líneas JSONL de una transcripción de Claude (texto o ruta de archivo). */
export function claudePlanEntries(text: string): ({ plan: string } | { file: string })[] {
  const found: ({ plan: string } | { file: string })[] = []
  for (const line of text.split('\n')) {
    if (!line.includes('ExitPlanMode')) continue
    let value: Record<string, unknown>
    try {
      value = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const content = (value['message'] as Record<string, unknown> | undefined)?.['content']
    if (!Array.isArray(content)) continue
    for (const part of content as Record<string, unknown>[]) {
      if (part['type'] !== 'tool_use' || part['name'] !== 'ExitPlanMode') continue
      const input = (part['input'] ?? {}) as Record<string, unknown>
      const plan = input['plan']
      const file = input['planFilePath'] ?? input['plan_file_path']
      if (typeof plan === 'string' && plan.trim()) found.push({ plan })
      else if (typeof file === 'string') found.push({ file })
    }
  }
  return found
}

/** Nombre de archivo seguro para una clave o un agente. */
export function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_')
}

export type Seed = Pick<PlanDoc, 'key' | 'agent' | 'harness' | 'model' | 'task'>

/**
 * Añade una versión si el contenido es nuevo (`hash` del contenido recortado). Devuelve null si ya
 * existía. Una versión nueva deja el plan pendiente otra vez.
 */
export function ingestVersion(existing: PlanDoc | null, seed: Seed, content: string, source: string, hash: string, ts: number): PlanDoc | null {
  const body = content.trim()
  if (!body) return null
  const doc: PlanDoc = existing
    ? { ...existing, agent: seed.agent, model: seed.model ?? existing.model, task: seed.task ?? existing.task }
    : { ...seed, versions: [], status: 'pending', comments: [] }
  if (doc.versions.some(version => version.hash === hash)) return null
  return { ...doc, versions: [...doc.versions, { n: doc.versions.length + 1, ts, source, hash, content: body }], status: 'pending' }
}

/** Registra una revisión del usuario sobre la última versión. */
export function reviewDoc(doc: PlanDoc, status: PlanStatus, comment: string | null, ts: number): PlanDoc {
  const text = comment?.trim()
  const version = doc.versions.length
  return { ...doc, status, comments: text ? [...doc.comments, { ts, version, text }] : doc.comments }
}

export const REVIEW_EVENT: Record<PlanStatus, string> = {
  approved: 'plan_approved',
  rejected: 'plan_rejected',
  changes: 'plan_changes_requested',
  pending: 'plan_commented',
}

/** Markdown de la última versión con metadatos y comentarios. */
export function exportMarkdown(doc: PlanDoc): string | null {
  const version = doc.versions[doc.versions.length - 1]
  if (!version) return null
  const lines = [`# Plan · ${doc.agent} (v${version.n})`, '', `- Arnés: ${doc.harness}`]
  if (doc.model) lines.push(`- Modelo: ${doc.model}`)
  if (doc.task) lines.push(`- Tarea: ${doc.task}`)
  lines.push(`- Estado: ${STATUS_LABEL[doc.status]}`, '', '---', '', version.content, '')
  if (doc.comments.length > 0) {
    lines.push('## Comentarios', '')
    for (const comment of doc.comments) lines.push(`- v${comment.version}: ${comment.text}`)
    lines.push('')
  }
  return lines.join('\n')
}

export type DiffLine = { sign: ' ' | '+' | '-'; text: string }

/** Diff de líneas por LCS (planes pequeños: coste cuadrático aceptable; se recorta a 400 líneas). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n').slice(0, 400)
  const b = after.split('\n').slice(0, 400)
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? (table[i + 1]![j + 1] ?? 0) + 1 : Math.max(table[i + 1]![j] ?? 0, table[i]![j + 1] ?? 0)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i] ?? '' })
      i++
      j++
    } else if ((table[i + 1]![j] ?? 0) >= (table[i]![j + 1] ?? 0)) {
      out.push({ sign: '-', text: a[i++] ?? '' })
    } else {
      out.push({ sign: '+', text: b[j++] ?? '' })
    }
  }
  while (i < a.length) out.push({ sign: '-', text: a[i++] ?? '' })
  while (j < b.length) out.push({ sign: '+', text: b[j++] ?? '' })
  return out
}
