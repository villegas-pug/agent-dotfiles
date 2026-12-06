// Pestaña Activity: filtro por tipo, orden (más reciente primero), clave de selección y resumen de cada entrada.
// Puro (sin $).
import type { ActivityKind, Envelope } from '../../types'

/** Tope de entradas mostradas (la auditoría ya está acotada por la fuente). */
export const ACTIVITY_LIMIT = 200

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['all', 'event', 'message', 'decision', 'plan']

export const ACTIVITY_KIND_LABEL: Record<ActivityKind, string> = { all: 'All', event: 'Status', message: 'Msgs', decision: 'Decisions', plan: 'Plans' }

/** Clave estable de una entrada (no hay id propio en `acc/v1`). */
export const activityKey = (entry: Envelope): string => `${entry.ts}|${entry.event}|${entry.agent ?? ''}`

function matches(entry: Envelope, kind: ActivityKind): boolean {
  switch (kind) {
    case 'all': return true
    case 'event': return entry.kind === 'event' || entry.kind === 'request' || entry.kind === 'result'
    case 'message': return entry.kind === 'message'
    case 'decision': return entry.kind === 'decision'
    case 'plan': return entry.kind === 'plan'
  }
}

/** Entradas del filtro, la más reciente primero. */
export function activityRows(entries: readonly Envelope[], kind: ActivityKind): Envelope[] {
  return entries.filter(entry => matches(entry, kind)).reverse().slice(0, ACTIVITY_LIMIT)
}

/** Resumen legible de una entrada de auditoría. */
export function activitySummary(entry: Envelope): string {
  const data = (entry.data ?? {}) as Record<string, unknown>
  switch (entry.event) {
    case 'agent_status_changed': return `${String(data['previous'] ?? '?')} → ${String(data['status'] ?? '?')}`
    case 'inbox_answer': return `"${String(data['option'] ?? '')}" (${data['received'] ? 'received' : 'not confirmed'})`
    case 'message_sent':
    case 'orchestrator_consulted': return `${String(data['chars'] ?? 0)} chars (${data['received'] ? 'delivered' : 'not confirmed'})`
    case 'plan_detected': return `v${String(data['version'] ?? '?')} from ${String(data['source'] ?? '?')}`
    default: return data['version'] !== undefined ? `v${String(data['version'])}` : ''
  }
}
