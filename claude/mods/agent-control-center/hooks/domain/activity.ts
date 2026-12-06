// Auditoría en JSONL (puro): diferencias de estado entre sondeos, anexado con tope y cola.
import type { Envelope, LiveAgent } from '../../types'
import { envelope, isEnvelope } from './contract'

/** Tope del archivo activo; al superarlo se rota a `activity.1.jsonl` (no hay append en $.fs). */
export const MAX_ACTIVITY_BYTES = 512 * 1024

/** Último estado visto por terminal. */
export type StatusMemo = Record<string, string>

/**
 * Compara el estado de cada agente con el anterior y devuelve los cambios como eventos
 * `agent_status_changed`. Un agente nuevo solo se registra si ya había memoria (no en el arranque).
 */
export function statusChanges(previous: StatusMemo | null, agents: readonly LiveAgent[], names: Map<string, string>, ts: number): { entries: Envelope[]; memo: StatusMemo } {
  const memo: StatusMemo = {}
  const entries: Envelope[] = []
  for (const agent of agents) {
    const key = agent.terminalId || agent.paneId
    memo[key] = agent.status
    const before = previous?.[key]
    if (previous && before !== agent.status) {
      entries.push(
        envelope('event', 'agent_status_changed', names.get(key) ?? agent.name ?? agent.paneId, { status: agent.status, previous: before ?? null, title: agent.title }, ts, {
          paneId: agent.paneId,
          workspaceId: agent.workspaceId,
        }),
      )
    }
  }
  return { entries, memo }
}

/** Añade líneas al texto actual; si superaría el tope, indica que hay que rotar antes. */
export function appendLines(current: string | null, entries: readonly Envelope[]): { text: string; mustRotate: boolean } {
  const added = entries.map(entry => `${JSON.stringify(entry)}\n`).join('')
  const base = current ?? ''
  const size = new TextEncoder().encode(base).length + new TextEncoder().encode(added).length
  return size > MAX_ACTIVITY_BYTES && base.length > 0 ? { text: added, mustRotate: true } : { text: base + added, mustRotate: false }
}

/** Últimas `limit` entradas válidas de un texto JSONL (la primera línea puede venir cortada). */
export function tailEntries(text: string, limit: number, isCut: boolean): Envelope[] {
  const lines = text.split('\n')
  if (isCut && lines.length > 0) lines.shift()
  const entries: Envelope[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as unknown
      if (isEnvelope(value)) entries.push(value)
    } catch {
      // Línea incompleta.
    }
  }
  return entries.slice(-limit)
}
