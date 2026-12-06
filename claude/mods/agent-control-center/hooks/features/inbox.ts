// Acciones de la pestaña Inbox: pedir confirmación de una respuesta, ejecutarla y consultar al orquestador.
import type { EngineInterface } from 'claude-code'
import type { InboxRequest } from '../../types'
import type { Actions } from '../actions'
import { askOrchestrator } from '../herdr/comms'
import type { Runtime } from '../runtime'
import { answerRequest } from '../sources/inbox'
import { getSnapshot } from '../state'

const KIND_LABEL = { permission: 'permission', question: 'question', planApproval: 'plan approval', unrecognized: 'request' } as const

export function registerInbox($: EngineInterface, rt: Runtime, act: Actions) {
  async function findRequest(id: string): Promise<InboxRequest | null> {
    const snap = await getSnapshot($)
    return snap?.requests.find(request => request.id === id) ?? null
  }

  act.register('answer', async confirm => {
    const request = await findRequest(confirm.target)
    if (!request) return { tone: 'warning', text: 'The request is gone (answered or changed).' }
    const result = await answerRequest($, rt, request, Number(confirm.payload['index']))
    if (!result.isOk) return { tone: result.code === 'stale' || result.code === 'duplicate' ? 'warning' : 'error', text: result.message }
    return result.value.isReceived
      ? { tone: 'success', text: `Answered ${request.agent} with "${result.value.key}" (${result.value.statusAfter})` }
      : { tone: 'warning', text: `Sent "${result.value.key}" to ${request.agent}; receipt not confirmed (${result.value.statusAfter})` }
  })

  async function requestAnswer(id: string, index: number): Promise<void> {
    const request = await findRequest(id)
    const choice = request?.options.find(option => option.index === index)
    if (!request || !choice) return
    const planWarning = request.kind === 'planApproval' && choice.role === 'approveOnce'
      ? 'Approving Claude\'s native plan dialog takes the agent out of Plan mode.'
      : null
    await act.requestConfirm({
      action: 'answer',
      target: id,
      summary: `Answer ${request.agent}'s ${KIND_LABEL[request.kind]} with "${choice.label}" (key ${choice.key})?`,
      warning: planWarning,
      payload: { index: String(index) },
    })
  }

  async function askAbout(id: string): Promise<void> {
    const request = await findRequest(id)
    const orchestrator = (await getSnapshot($))?.orchestrator
    if (!request || !orchestrator) return
    await act.withBusy(`Asking ${orchestrator.name}…`, async () => {
      const result = await askOrchestrator($, rt.root, orchestrator, {
        subject: 'inbox_request',
        about: request.agent,
        context: { kind: request.kind, question: request.question, detail: request.detail, options: request.options.map(o => o.label), rule: request.rule },
        ask: 'Analiza esta solicitud de un agente y recomienda qué opción elegir y por qué.',
      })
      if (!result.isOk) return { tone: 'error', text: result.message }
      return { tone: 'success', text: `Asked ${orchestrator.name}. Read its answer in its pane; you decide.` }
    })
  }

  return { requestAnswer, askAbout }
}

export type InboxActions = ReturnType<typeof registerInbox>
