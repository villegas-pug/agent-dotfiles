// Comunicación con paneles: mensajes verificados, consulta al orquestador, interrupción, logs y foco.
import type { EngineInterface } from 'claude-code'
import type { OrchestratorChoice } from '../../types'
import { envelope, orchestratorMessage } from '../domain/contract'
import { cleanText, stripTerminal } from '../domain/terminal'
import { recordActivity } from '../sources/activity'
import { herdrCall, herdrRead, type HerdrResult } from './run'

/** Plazo de verificación de entrega: Herdr confirma que el agente pasó a `working`/`blocked`. */
const DELIVERY_MS = 15_000

export type Delivery = { isReceived: boolean; detail: string }

/** Envía texto a un agente y verifica la entrega con `agent prompt --wait`. */
export async function sendMessage(
  $: EngineInterface,
  root: string,
  pane: string,
  agent: string,
  text: string,
  purpose: string,
): Promise<HerdrResult<Delivery>> {
  const clean = cleanText(text, 'message', true)
  if (!clean.isOk) return { isOk: false, code: 'invalid_text', message: clean.message }
  const args = ['agent', 'prompt', pane, clean.value, '--wait', '--until', 'working', '--until', 'blocked', '--timeout', String(DELIVERY_MS)]
  const result = await herdrCall($, args, DELIVERY_MS + 8_000)
  let delivery: Delivery
  if (result.isOk) {
    const status = (result.value['agent'] as Record<string, unknown> | undefined)?.['agent_status']
    delivery = { isReceived: true, detail: typeof status === 'string' ? status : 'working' }
  } else if (result.code === 'agent_blocked') {
    return { isOk: false, code: 'agent_blocked', message: 'El agente espera una respuesta: resuélvela en Inbox o en su panel.' }
  } else if (result.code === 'timeout' || result.code === 'agent_prompt_stalled') {
    delivery = { isReceived: false, detail: result.code }
  } else {
    return result
  }
  const ts = await $.clock.now()
  await recordActivity($, root, [
    envelope('message', purpose, agent, { chars: Array.from(clean.value).length, received: delivery.isReceived, detail: delivery.detail }, ts, { paneId: pane }),
  ]).catch(() => undefined)
  return { isOk: true, value: delivery }
}

/** Pide un análisis al orquestador. El contexto viaja como datos no confiables; decide el usuario. */
export async function askOrchestrator(
  $: EngineInterface,
  root: string,
  orchestrator: OrchestratorChoice,
  consultation: { subject: string; about: string; context: unknown; ask: string },
): Promise<HerdrResult<Delivery>> {
  const ts = await $.clock.now()
  const text = orchestratorMessage(consultation.subject, consultation.about, consultation.context, consultation.ask, ts)
  return sendMessage($, root, orchestrator.paneId, orchestrator.name, text, 'orchestrator_consulted')
}

/** Interrumpe el turno en curso con Esc (la UI pide confirmación antes). */
export async function interrupt($: EngineInterface, root: string, pane: string, agent: string): Promise<HerdrResult<null>> {
  const result = await herdrCall($, ['agent', 'send-keys', pane, 'esc'])
  if (!result.isOk) return result
  const ts = await $.clock.now()
  await recordActivity($, root, [envelope('decision', 'agent_interrupted', agent, { key: 'esc', decided_by: 'user' }, ts, { paneId: pane })]).catch(() => undefined)
  return { isOk: true, value: null }
}

/** Salida reciente del panel. Con el agente activo, Herdr solo permite la vista visible. */
export async function readLogs($: EngineInterface, pane: string, lines: number): Promise<HerdrResult<string>> {
  const recent = await herdrRead($, pane, 'recent-unwrapped', lines)
  if (recent.isOk) return { isOk: true, value: stripTerminal(recent.value) }
  if (recent.code !== 'agent_not_idle') return recent
  const visible = await herdrRead($, pane, 'visible', lines)
  return visible.isOk ? { isOk: true, value: stripTerminal(visible.value) } : visible
}

/** Enfoca el panel del agente en Herdr. */
export async function focusPane($: EngineInterface, pane: string): Promise<HerdrResult<null>> {
  const result = await herdrCall($, ['agent', 'focus', pane])
  return result.isOk ? { isOk: true, value: null } : result
}
