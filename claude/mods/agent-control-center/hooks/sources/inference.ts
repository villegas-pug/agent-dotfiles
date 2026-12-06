// Localiza y lee transcripciones nativas (Claude, Codex) para inferir configuración. Solo lectura.
// Caché por terminal: la transcripción solo se relee cuando el agente completa un turno.
import type { EngineInterface } from 'claude-code'
import type { LiveAgent } from '../../types'
import { isSafeId, parseClaude, parseCodex, type Inferred } from '../domain/transcript'
import type { Runtime } from '../runtime'
import { joinPath } from '../util'
import { listDir, readTail } from './files'

const TAIL_BYTES = 512 * 1024
const MAX_CODEX_DAYS = 60

/** Transcripción de Claude: `~/.claude/projects/<proyecto>/<id>.jsonl`. */
export async function claudeTranscript($: EngineInterface, rt: Runtime, session: string): Promise<string | null> {
  if (!isSafeId(session) || !rt.claudeDir) return null
  const projects = joinPath(rt.claudeDir, 'projects')
  for (const entry of await listDir($, projects)) {
    if (entry.kind !== 'dir') continue
    const path = joinPath(projects, entry.name, `${session}.jsonl`)
    try {
      if (await $.fs.exists(path)) return path
    } catch {
      // Sigue buscando.
    }
  }
  return null
}

const newestFirst = (names: string[]) => names.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))

/** Rollout de Codex cuyo nombre termina en `<id>.jsonl`, acotado a los días más recientes. */
export async function codexRollout($: EngineInterface, rt: Runtime, session: string): Promise<string | null> {
  if (!isSafeId(session) || !rt.codexDir) return null
  const base = joinPath(rt.codexDir, 'sessions')
  const suffix = `${session}.jsonl`
  let days = 0
  for (const year of newestFirst((await listDir($, base)).map(e => e.name))) {
    for (const month of newestFirst((await listDir($, joinPath(base, year))).map(e => e.name))) {
      for (const day of newestFirst((await listDir($, joinPath(base, year, month))).map(e => e.name))) {
        if (++days > MAX_CODEX_DAYS) return null
        const found = (await listDir($, joinPath(base, year, month, day))).find(e => e.name.endsWith(suffix))
        if (found) return joinPath(base, year, month, day, found.name)
      }
    }
  }
  return null
}

export async function inferAgent($: EngineInterface, rt: Runtime, agent: LiveAgent): Promise<Inferred | null> {
  if (!agent.session) return null
  let path: string | null = null
  if (agent.harness === 'claude') path = await claudeTranscript($, rt, agent.session)
  else if (agent.harness === 'codex') path = await codexRollout($, rt, agent.session)
  if (!path) return null
  const text = await readTail($, path, TAIL_BYTES)
  if (text === null) return null
  const parsed = agent.harness === 'claude' ? parseClaude(text) : parseCodex(text)
  return { ...parsed, transcript: path }
}

/** Caché por terminal invalidada por `completion_seq` (datos planos; se reinicia al recargar). */
export type InferenceCache = Map<string, { seq: number | null; session: string | null; value: Inferred | null }>

const cacheKey = (agent: LiveAgent) => agent.terminalId || agent.paneId

/** Inferencia con caché: solo relee la transcripción cuando el agente completa un turno. */
export async function inferCached($: EngineInterface, rt: Runtime, cache: InferenceCache, agent: LiveAgent): Promise<Inferred | null> {
  const key = cacheKey(agent)
  const hit = cache.get(key)
  if (hit && hit.seq === agent.completionSeq && hit.session === agent.session) return hit.value
  let value: Inferred | null = null
  try {
    value = await inferAgent($, rt, agent)
  } catch {
    value = null
  }
  cache.set(key, { seq: agent.completionSeq, session: agent.session, value })
  return value
}

/** Valor ya calculado (síncrono) para construir la vista. */
export function peekInferred(cache: InferenceCache, agent: LiveAgent): Inferred | null {
  return cache.get(cacheKey(agent))?.value ?? null
}

/** Olvida terminales que ya no existen. */
export function retainInferred(cache: InferenceCache, keys: ReadonlySet<string>): void {
  for (const key of cache.keys()) if (!keys.has(key)) cache.delete(key)
}
