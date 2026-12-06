// Acciones de la pestaña Plans: ver versiones o diff, revisar (aprobar, pedir cambios, rechazar),
// comentar y exportar. Revisar solo registra la decisión: no envía nada al agente ni cambia permisos.
import type { EngineInterface } from 'claude-code'
import type { PlanStatus } from '../../types'
import type { Actions } from '../actions'
import { STATUS_LABEL } from '../domain/plans'
import type { Runtime } from '../runtime'
import { exportPlan, loadPlan, reviewPlan } from '../sources/plans'
import { setPlanView } from '../state'

export function registerPlans($: EngineInterface, rt: Runtime, act: Actions) {
  async function showVersion(key: string, version: number, isDiff: boolean): Promise<void> {
    await setPlanView($, () => ({ key, version, isDiff }))
  }

  async function review(key: string, status: PlanStatus): Promise<void> {
    await act.withBusy('Saving review…', async () => {
      const doc = await reviewPlan($, rt.root, key, status, null)
      return doc
        ? { tone: 'success', text: `${doc.agent}: plan v${doc.versions.length} marked ${STATUS_LABEL[status]} (nothing was sent to the agent).` }
        : { tone: 'warning', text: 'The plan no longer exists.' }
    })
  }

  act.registerDraft('comment', async (draft, text) => {
    const doc = await loadPlan($, rt.root, draft.target)
    if (!doc) return { tone: 'warning', text: 'The plan no longer exists.' }
    await reviewPlan($, rt.root, draft.target, doc.status, text)
    return { tone: 'success', text: `Comment saved on ${doc.agent} v${doc.versions.length}.` }
  })

  async function exportLatest(key: string): Promise<void> {
    await act.withBusy('Exporting…', async () => {
      const path = await exportPlan($, rt.root, key)
      if (!path) return { tone: 'warning', text: 'The plan has no versions.' }
      return { tone: 'success', text: `Exported to ${path}` }
    })
  }

  return { showVersion, review, exportLatest }
}

export type PlanActions = ReturnType<typeof registerPlans>
