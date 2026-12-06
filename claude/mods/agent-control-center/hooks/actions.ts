// Intenciones del usuario (clics): abrir/cerrar panel, pestañas, selección, mensajes y confirmaciones.
// Toda operación con efectos en un agente pasa por requestConfirm → confirmAction (aprobación explícita).
// Cada pestaña registra sus ejecutores y manejadores de borrador; este módulo no conoce sus detalles.
import type { EngineInterface, UiOpenResult } from 'claude-code'
import type { AgentView, Confirm, Draft, Notice, Tab } from '../types'
import { askOrchestrator, focusPane, interrupt, readLogs, sendMessage } from './herdr/comms'
import type { Monitor } from './monitor'
import { PANE_ID, type Runtime } from './runtime'
import { saveOrchestrator } from './sources/store'
import { getConfirm, getDraft, getSnapshot, setBusy, setConfirm, setDraft, setIsPaneOpen, setNotice, setOutput, setSelected, setTab } from './state'
import { errorText } from './util'

/** Ejecuta una acción confirmada y devuelve el aviso que se mostrará. */
export type Executor = (confirm: NonNullable<Confirm>) => Promise<Notice>
/** Procesa el texto enviado desde un `Input` del panel. */
export type DraftHandler = (draft: NonNullable<Draft>, text: string) => Promise<Notice>

const ok = (text: string): Notice => ({ tone: 'success', text })
const warn = (text: string): Notice => ({ tone: 'warning', text })
const bad = (text: string): Notice => ({ tone: 'error', text })

export function createActions($: EngineInterface, rt: Runtime, monitor: Monitor) {
  const executors = new Map<string, Executor>()
  const draftHandlers = new Map<string, DraftHandler>()

  /** Ejecuta trabajo con indicador de progreso, aviso final y refresco. */
  async function withBusy(label: string, work: () => Promise<Notice>): Promise<void> {
    await setBusy($, () => ({ label }))
    let notice: Notice
    try {
      notice = await work()
    } catch (error) {
      notice = bad(errorText(error))
    }
    await setBusy($, () => null)
    await setNotice($, () => notice)
    monitor.scheduleRefresh(200)
  }

  async function findAgent(terminal: string): Promise<AgentView | null> {
    const snap = await getSnapshot($)
    return snap?.agents.find(view => (view.live.terminalId || view.live.paneId) === terminal) ?? null
  }

  // --- Panel -------------------------------------------------------------------------------

  async function afterOpen(placed: UiOpenResult | { isPlaced: false; reason?: string }): Promise<boolean> {
    if (!placed.isPlaced) {
      $.ui.toast(`Agent Control Center: the panel can't be placed here (${'reason' in placed ? placed.reason : 'no surface'})`)
      return false
    }
    await setIsPaneOpen($, () => true)
    monitor.scheduleRefresh(0)
    return true
  }

  async function closePane(): Promise<void> {
    await markClosed()
    await $.ui.close({ id: PANE_ID })
  }

  async function markClosed(): Promise<void> {
    await setIsPaneOpen($, () => false)
    await setConfirm($, () => null)
    await setDraft($, () => null)
  }

  async function showTab(tab: Tab): Promise<void> {
    await setTab($, () => tab)
    await setConfirm($, () => null)
    await setDraft($, () => null)
    await setOutput($, () => null)
    await setNotice($, () => null)
  }

  async function select(tab: Tab, key: string): Promise<void> {
    await setSelected($, selected => ({ ...selected, [tab]: key }))
    await setConfirm($, () => null)
    await setDraft($, () => null)
  }

  async function refresh(): Promise<void> {
    await monitor.refresh()
  }

  // --- Confirmaciones y borradores ----------------------------------------------------------

  function register(action: string, executor: Executor): void {
    executors.set(action, executor)
  }

  function registerDraft(purpose: NonNullable<Draft>['purpose'], handler: DraftHandler): void {
    draftHandlers.set(purpose, handler)
  }

  async function requestConfirm(confirm: NonNullable<Confirm>): Promise<void> {
    await setDraft($, () => null)
    await setConfirm($, () => confirm)
  }

  async function cancelConfirm(): Promise<void> {
    await setConfirm($, () => null)
  }

  async function confirmAction(): Promise<void> {
    const pending = await getConfirm($)
    if (!pending) return
    await setConfirm($, () => null)
    const executor = executors.get(pending.action)
    if (!executor) {
      await setNotice($, () => bad(`Unknown action: ${pending.action}`))
      return
    }
    await withBusy(pending.summary, () => executor(pending))
  }

  async function startDraft(purpose: NonNullable<Draft>['purpose'], target: string, text = '', carry: string | null = null): Promise<void> {
    await setConfirm($, () => null)
    await setDraft($, () => ({ purpose, target, text, carry }))
  }

  async function cancelDraft(): Promise<void> {
    await setDraft($, () => null)
  }

  async function submitDraft(text: string): Promise<void> {
    const draft = await getDraft($)
    if (!draft) return
    const handler = draftHandlers.get(draft.purpose)
    if (!handler) return
    await setDraft($, () => null)
    await withBusy('Sending…', () => handler(draft, text))
  }

  async function dismissOutput(): Promise<void> {
    await setOutput($, () => null)
  }

  // --- Agents ------------------------------------------------------------------------------

  async function focus(terminal: string): Promise<void> {
    const view = await findAgent(terminal)
    if (!view) return
    await withBusy(`Focusing ${view.name}…`, async () => {
      const result = await focusPane($, view.live.paneId)
      return result.isOk ? ok(`${view.name} focused in Herdr`) : bad(result.message)
    })
  }

  async function showLogs(terminal: string): Promise<void> {
    const view = await findAgent(terminal)
    if (!view) return
    await withBusy(`Reading ${view.name}…`, async () => {
      const result = await readLogs($, view.live.paneId, 200)
      if (!result.isOk) return bad(result.message)
      await setOutput($, () => ({ title: `Output · ${view.name}`, text: result.value.trimEnd() || '(empty)' }))
      return null
    })
  }

  async function requestInterrupt(terminal: string): Promise<void> {
    const view = await findAgent(terminal)
    if (!view) return
    await requestConfirm({
      action: 'interrupt',
      target: terminal,
      summary: `Interrupt ${view.name}? Sends Esc to its pane (${view.live.paneId}).`,
      warning: view.isHost ? 'This is the current Claude Code session.' : null,
      payload: {},
    })
  }

  register('interrupt', async confirm => {
    const view = await findAgent(confirm.target)
    if (!view) return warn('The agent is gone.')
    const result = await interrupt($, rt.root, view.live.paneId, view.name)
    return result.isOk ? ok(`Esc sent to ${view.name}`) : bad(result.message)
  })

  registerDraft('message', async (draft, text) => {
    const view = await findAgent(draft.target)
    if (!view) return warn('The agent is gone.')
    const result = await sendMessage($, rt.root, view.live.paneId, view.name, text, 'message_sent')
    if (!result.isOk) return bad(result.message)
    return result.value.isReceived ? ok(`Delivered to ${view.name} (${result.value.detail})`) : warn(`Sent to ${view.name}, delivery not confirmed (${result.value.detail})`)
  })

  registerDraft('ask', async (draft, text) => {
    const snap = await getSnapshot($)
    const orchestrator = snap?.orchestrator
    if (!orchestrator) return warn('Choose an orchestrator first (Agents → ★ Orchestrator).')
    const view = await findAgent(draft.target)
    const result = await askOrchestrator($, rt.root, orchestrator, {
      subject: 'agent',
      about: view?.name ?? draft.target,
      context: view ? { name: view.name, harness: view.harness, state: view.live.status, task: view.task, note: view.note } : {},
      ask: text,
    })
    if (!result.isOk) return bad(result.message)
    return result.value.isReceived ? ok(`Asked ${orchestrator.name}. Its answer stays in its pane; you decide.`) : warn('Sent to the orchestrator, delivery not confirmed.')
  })

  async function setOrchestrator(terminal: string): Promise<void> {
    const view = await findAgent(terminal)
    if (!view) return
    await saveOrchestrator($, { terminalId: view.live.terminalId, paneId: view.live.paneId, name: view.name })
    await setNotice($, () => ok(`${view.name} is now the orchestrator (it advises; you decide).`))
    monitor.scheduleRefresh(0)
  }

  async function clearOrchestrator(): Promise<void> {
    await saveOrchestrator($, null)
    await setNotice($, () => ok('Orchestrator cleared.'))
    monitor.scheduleRefresh(0)
  }

  return {
    afterOpen,
    closePane,
    markClosed,
    showTab,
    select,
    refresh,
    register,
    registerDraft,
    requestConfirm,
    cancelConfirm,
    confirmAction,
    startDraft,
    cancelDraft,
    submitDraft,
    dismissOutput,
    withBusy,
    findAgent,
    focus,
    showLogs,
    requestInterrupt,
    setOrchestrator,
    clearOrchestrator,
  }
}

export type Actions = ReturnType<typeof createActions>
