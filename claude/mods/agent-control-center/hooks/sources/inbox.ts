// Bandeja: solicitudes de agentes `blocked` y respuesta con garantías.
// Antes de enviar teclas: vigencia (seq + huella), reclamación única entre sesiones en $.store,
// envío, verificación de recepción y auditoría. Nunca se responde por la sesión anfitriona.
import type { EngineInterface } from 'claude-code'
import type { AgentView, InboxRequest, LiveAgent } from '../../types'
import { envelope } from '../domain/contract'
import { fingerprintMaterial, recognize, RECOGNIZED_HARNESSES, withheldReason } from '../domain/inbox'
import { stripTerminal } from '../domain/terminal'
import { parseAgent } from '../herdr/parse'
import { herdrCall, herdrRead, type HerdrResult } from '../herdr/run'
import type { Runtime } from '../runtime'
import { sha256 } from '../util'
import { recordActivity } from './activity'
import { claimAnswer, isAnswered, pruneAnswered } from './store'

export type InboxCache = Map<string, InboxRequest>

const fail = (code: string, message: string): HerdrResult<never> => ({ isOk: false, code, message })

export function requestId(agent: LiveAgent): string {
  return `${agent.terminalId}:${agent.stateSeq ?? '?'}`
}

async function fingerprint(material: string): Promise<string> {
  return (await sha256(material)).slice(0, 24)
}

/** Regla de detección que Herdr usó para marcar el bloqueo (`agent explain --json`). */
export async function matchedRule($: EngineInterface, pane: string): Promise<string | null> {
  const result = await herdrCall($, ['agent', 'explain', pane, '--json'])
  if (!result.isOk) return null
  const rule = result.value['matched_rule']
  if (typeof rule === 'string') return rule
  const id = (rule as Record<string, unknown> | undefined)?.['id']
  return typeof id === 'string' ? id : null
}

async function visibleScreen($: EngineInterface, pane: string): Promise<HerdrResult<string>> {
  const read = await herdrRead($, pane, 'visible', 80)
  return read.isOk ? { isOk: true, value: stripTerminal(read.value) } : read
}

/** Construye la solicitud de un agente bloqueado (lee su pantalla visible). */
export async function inspectRequest($: EngineInterface, view: AgentView, rule: string | null, ts: number): Promise<HerdrResult<InboxRequest>> {
  const agent = view.live
  const screen = await visibleScreen($, agent.paneId)
  if (!screen.isOk) return screen
  const recognized = RECOGNIZED_HARNESSES.includes(agent.harness ?? '') ? recognize(screen.value) : null
  const kind = recognized?.kind ?? 'unrecognized'
  return {
    isOk: true,
    value: {
      id: requestId(agent),
      agent: view.name,
      harness: agent.harness ?? '?',
      paneId: agent.paneId,
      terminalId: agent.terminalId,
      workspaceId: agent.workspaceId,
      seq: agent.stateSeq,
      fingerprint: await fingerprint(fingerprintMaterial(recognized, screen.value)),
      rule,
      kind,
      question: recognized?.question ?? '',
      detail: recognized?.detail ?? [],
      options: recognized?.options ?? [],
      screen: screen.value,
      ts,
      withheld: withheldReason(kind, view),
    },
  }
}

/** Solicitudes actuales: una por agente bloqueado, sin releer pantallas ya inspeccionadas. */
export async function collectRequests($: EngineInterface, cache: InboxCache, views: readonly AgentView[], ts: number): Promise<InboxRequest[]> {
  const current = new Set<string>()
  for (const view of views) {
    if (view.live.status !== 'blocked') continue
    const id = requestId(view.live)
    current.add(id)
    if (cache.has(id) || (await isAnswered($, id))) continue
    const inspected = await inspectRequest($, view, await matchedRule($, view.live.paneId), ts)
    if (inspected.isOk) cache.set(id, inspected.value)
  }
  for (const id of [...cache.keys()]) {
    if (!current.has(id) || (await isAnswered($, id))) cache.delete(id)
  }
  return [...cache.values()].sort((a, b) => a.ts - b.ts)
}

async function occupant($: EngineInterface, pane: string): Promise<LiveAgent | null> {
  const result = await herdrCall($, ['agent', 'get', pane])
  return result.isOk ? parseAgent(result.value['agent']) : null
}

/** Comprueba que la solicitud sigue vigente: mismo terminal, sigue bloqueado, mismo seq y mismo diálogo. */
export async function ensureFresh($: EngineInterface, request: InboxRequest): Promise<HerdrResult<null>> {
  const current = await occupant($, request.paneId)
  if (!current) return fail('stale', 'El agente ya no está disponible.')
  if (current.terminalId !== request.terminalId || current.status !== 'blocked' || current.stateSeq !== request.seq) {
    return fail('stale', 'La solicitud cambió o ya fue respondida. Actualiza la bandeja.')
  }
  const screen = await visibleScreen($, request.paneId)
  if (!screen.isOk) return screen
  const recognized = request.options.length > 0 ? recognize(screen.value) : null
  if ((await fingerprint(fingerprintMaterial(recognized, screen.value))) !== request.fingerprint) {
    return fail('stale', 'El diálogo visible ya no coincide con la solicitud revisada.')
  }
  return { isOk: true, value: null }
}

/** Espera a que el agente salga del bloqueo o cambie de secuencia. */
async function verifyReceipt($: EngineInterface, request: InboxRequest, withinMs: number): Promise<{ isReceived: boolean; status: string }> {
  const started = await $.clock.now()
  let status = 'unknown'
  while ((await $.clock.now()) - started < withinMs) {
    const current = await occupant($, request.paneId)
    if (current) {
      status = current.status
      if (status !== 'blocked' || current.stateSeq !== request.seq) return { isReceived: true, status }
    }
    await $.clock.sleep(250)
  }
  return { isReceived: false, status }
}

export type Outcome = { key: string; isReceived: boolean; statusAfter: string }

/** Responde una solicitud reconocida con la opción `index`. Garantiza vigencia, unicidad y auditoría. */
export async function answerRequest($: EngineInterface, rt: Runtime, request: InboxRequest, index: number): Promise<HerdrResult<Outcome>> {
  const choice = request.options.find(option => option.index === index)
  if (!choice) return fail('not_allowed', 'La opción no existe en la solicitud.')
  if (rt.hostPane !== null && request.paneId === rt.hostPane) {
    return fail('not_allowed', 'Es esta misma sesión: responde en su diálogo.')
  }
  if (!choice.isAllowed || request.kind === 'unrecognized' || request.withheld) {
    return fail('not_allowed', choice.reason ?? request.withheld ?? 'Opción no permitida.')
  }
  if (await isAnswered($, request.id)) return fail('duplicate', 'Esta solicitud ya fue respondida.')
  const fresh = await ensureFresh($, request)
  if (!fresh.isOk) return fresh
  // Se reclama antes de enviar: ante un fallo intermedio o dos sesiones a la vez, nunca se envía dos veces.
  const now = await $.clock.now()
  if (!(await claimAnswer($, request.id, now))) return fail('duplicate', 'Esta solicitud ya fue respondida.')
  const sent = await herdrCall($, ['agent', 'send-keys', request.paneId, choice.key])
  const receipt = sent.isOk ? await verifyReceipt($, request, 3_000) : { isReceived: false, status: `send_failed:${sent.code}` }
  try {
    await recordActivity($, rt.root, [
      envelope('decision', 'inbox_answer', request.agent, {
        request: request.id, kind: request.kind, question: request.question, detail: request.detail,
        option: choice.label, key: choice.key, received: receipt.isReceived, status_after: receipt.status, decided_by: 'user',
      }, now, { paneId: request.paneId, workspaceId: request.workspaceId }),
    ])
    await pruneAnswered($, now)
  } catch {
    // La respuesta ya se envió; la auditoría no la invalida.
  }
  if (!sent.isOk) return sent
  return { isOk: true, value: { key: choice.key, isReceived: receipt.isReceived, statusAfter: receipt.status } }
}
