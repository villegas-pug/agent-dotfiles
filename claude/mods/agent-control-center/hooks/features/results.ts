// Acciones de la pestaña Results: avanzar la ejecución, leer la respuesta, verificar la configuración
// nativa, aceptar con evidencia (dos pasos: evidencia y resumen), pedir seguimiento y pausar.
// Solo las ejecuciones del mod son operables; las de la skill se muestran en solo lectura.
import type { EngineInterface } from 'claude-code'
import type { Notice, ResultItem } from '../../types'
import type { Actions } from '../actions'
import { advanceRun, agentAction, readAgentOutput, setPaused } from '../orchestration/runtime'
import type { RunState } from '../orchestration/model'
import type { Runtime } from '../runtime'
import { getSnapshot, setOutput } from '../state'
import { errorText } from '../util'

function summarize(state: RunState): Notice {
  const counts = new Map<string, number>()
  for (const record of Object.values(state.agents)) counts.set(record.status, (counts.get(record.status) ?? 0) + 1)
  return { tone: 'success', text: `Run updated: ${[...counts].map(([status, n]) => `${n} ${status}`).join(' · ')}` }
}

export function registerResults($: EngineInterface, rt: Runtime, act: Actions) {
  async function find(key: string): Promise<ResultItem | null> {
    const [dir, agent] = key.split('|')
    return (await getSnapshot($))?.results.find(item => item.dir === dir && item.agent === agent) ?? null
  }

  async function advance(key: string): Promise<void> {
    const item = await find(key)
    if (!item?.isOperable) return
    await act.withBusy('Advancing the run (dispatches to ready agents)…', async () => summarize(await advanceRun($, rt, item.dir)))
  }

  async function readOutput(key: string): Promise<void> {
    const item = await find(key)
    if (!item) return
    await act.withBusy(`Reading ${item.agent}…`, async () => {
      const output = await readAgentOutput($, item.dir, item.agent)
      const text = output.native ? `── Native answer ──\n${output.native}\n\n── Screen ──\n${output.text}` : output.text
      await setOutput($, () => ({ title: `Answer · ${item.agent}`, text: text.trimEnd() || '(empty)' }))
      return null
    })
  }

  async function togglePause(key: string): Promise<void> {
    const item = await find(key)
    if (!item?.isOperable) return
    await act.withBusy(item.isPaused ? 'Resuming…' : 'Pausing…', async () => {
      const state = await setPaused($, item.dir, !item.isPaused)
      return { tone: 'success', text: state.paused ? 'Run paused: nothing is dispatched or accepted.' : 'Run resumed.' }
    })
  }

  async function run(key: string, work: (item: ResultItem) => Promise<RunState>): Promise<Notice> {
    const item = await find(key)
    if (!item?.isOperable) return { tone: 'warning', text: 'This run is read-only here.' }
    try {
      return summarize(await work(item))
    } catch (error) {
      return { tone: 'error', text: errorText(error) }
    }
  }

  act.registerDraft('evidence', async (draft, text) => {
    // Primer paso: la evidencia se conserva en el borrador del resumen.
    await act.startDraft('summary', draft.target, '', text)
    return null
  })
  act.registerDraft('summary', async (draft, text) =>
    run(draft.target, item => agentAction($, rt, item.dir, item.agent, { kind: 'accept', evidence: draft.carry ?? '', summary: text })))
  act.registerDraft('verify', async (draft, text) =>
    run(draft.target, item => agentAction($, rt, item.dir, item.agent, { kind: 'verify', evidence: text })))
  act.registerDraft('followup', async (draft, text) =>
    run(draft.target, item => agentAction($, rt, item.dir, item.agent, { kind: 'followUp', task: text })))

  return { advance, readOutput, togglePause }
}

export type ResultActions = ReturnType<typeof registerResults>
