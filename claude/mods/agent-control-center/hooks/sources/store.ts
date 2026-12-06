// Valores compartidos entre sesiones en $.store (un JSON del mod bajo la configuración de Claude Code).
// Las reclamaciones usan `ifVersion`, atómico entre sesiones: así una sola sesión responde o registra.
import type { EngineInterface } from 'claude-code'
import type { OrchestratorChoice } from '../../types'
import type { StatusMemo } from '../domain/activity'

const ORCHESTRATOR = 'orchestrator'
const STATUS = 'status-memo'
const ANSWERED_PREFIX = 'answered:'
const ANSWERED_TTL = 24 * 60 * 60_000

export async function loadOrchestrator($: EngineInterface): Promise<OrchestratorChoice | null> {
  const value = (await $.store.get(ORCHESTRATOR)) as OrchestratorChoice | undefined
  return value && typeof value.terminalId === 'string' ? value : null
}

export async function saveOrchestrator($: EngineInterface, choice: OrchestratorChoice | null): Promise<void> {
  if (choice) await $.store.set(ORCHESTRATOR, choice)
  else await $.store.delete(ORCHESTRATOR)
}

/**
 * Lee la memoria de estados, deja que `compute` derive la nueva y la escribe solo si nadie la cambió.
 * Devuelve true si esta sesión ganó la escritura (y por tanto debe registrar los cambios).
 */
export async function claimStatusMemo($: EngineInterface, compute: (previous: StatusMemo | null) => StatusMemo): Promise<boolean> {
  const held = await $.store.get(STATUS, { isVersioned: true })
  const previous = (held.value as StatusMemo | undefined) ?? null
  const result = await $.store.set(STATUS, compute(previous), { ifVersion: held.version })
  return result.isSet
}

/** Clave de deduplicación del Inbox: (terminal, state_change_seq). */
export function answeredKey(requestId: string): string {
  return `${ANSWERED_PREFIX}${requestId}`
}

/** Reclama la respuesta de una solicitud. Solo una sesión, una vez, obtiene true. */
export async function claimAnswer($: EngineInterface, requestId: string, ts: number): Promise<boolean> {
  const result = await $.store.set(answeredKey(requestId), { ts }, { ifVersion: 0 })
  return result.isSet
}

export async function isAnswered($: EngineInterface, requestId: string): Promise<boolean> {
  return (await $.store.get(answeredKey(requestId))) !== undefined
}

/** Poda reclamaciones antiguas para no crecer sin límite (el store tiene un tope de 4 MiB). */
export async function pruneAnswered($: EngineInterface, now: number): Promise<void> {
  for (const key of await $.store.keys()) {
    if (!key.startsWith(ANSWERED_PREFIX)) continue
    const value = (await $.store.get(key)) as { ts?: number } | undefined
    if (!value?.ts || now - value.ts > ANSWERED_TTL) await $.store.delete(key)
  }
}

/** Candado compartido con caducidad (despliegues). Devuelve una función para liberarlo o null. */
export async function acquireLock($: EngineInterface, name: string, now: number, ttlMs = 10 * 60_000): Promise<(() => Promise<void>) | null> {
  const key = `lock:${name}`
  const held = await $.store.get(key, { isVersioned: true })
  const owner = held.value as { ts?: number } | undefined
  if (owner?.ts && now - owner.ts < ttlMs) return null
  const claim = await $.store.set(key, { ts: now }, { ifVersion: held.version })
  if (!claim.isSet) return null
  return async () => {
    await $.store.delete(key, { ifVersion: claim.version })
  }
}

/** Caché genérica con TTL. */
export async function cached<T>($: EngineInterface, key: string, now: number, ttlMs: number): Promise<T | null> {
  const value = (await $.store.get(`cache:${key}`)) as { ts: number; value: T } | undefined
  return value && now - value.ts < ttlMs ? value.value : null
}

export async function putCache($: EngineInterface, key: string, now: number, value: unknown): Promise<void> {
  await $.store.set(`cache:${key}`, { ts: now, value })
}
