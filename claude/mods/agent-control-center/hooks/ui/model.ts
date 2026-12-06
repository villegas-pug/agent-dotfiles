// View-model: lee el estado (suscribiendo el dibujo) y deriva lo que la UI necesita. Nunca ejecuta procesos.
import type { EngineInterface } from 'claude-code'
import type { Busy, Confirm, DelegateForm, Draft, Notice, Output, PaneUi, PlanView, Snapshot, Tab } from '../../types'
import { getBusy, getConfirm, getDelegate, getDraft, getNotice, getNow, getOutput, getPaneUi, getPlanView, getSelected, getSnapshot, getTab } from '../state'

export type ViewModel = {
  snap: Snapshot | null
  tab: Tab
  selected: Record<string, string>
  busy: Busy
  confirm: Confirm
  notice: Notice
  draft: Draft
  planView: PlanView
  output: Output
  delegate: DelegateForm
  paneUi: PaneUi
  now: number
}

export async function loadViewModel($: EngineInterface): Promise<ViewModel> {
  const snap = await getSnapshot($)
  const now = Math.max(await getNow($), snap?.at ?? 0)
  return {
    snap,
    tab: await getTab($),
    selected: await getSelected($),
    busy: await getBusy($),
    confirm: await getConfirm($),
    notice: await getNotice($),
    draft: await getDraft($),
    planView: await getPlanView($),
    output: await getOutput($),
    delegate: await getDelegate($),
    paneUi: await getPaneUi($),
    now,
  }
}

/**
 * Elemento seleccionado de una lista: el guardado si sigue existiendo; si no, el primero que `isPreferred`
 * acepte (p. ej. un agente antes que un encabezado de workspace) y, en último término, el primero.
 */
export function pickSelected<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  saved: string | undefined,
  isPreferred: (item: T) => boolean = () => true,
): T | null {
  return items.find(item => keyOf(item) === saved) ?? items.find(isPreferred) ?? items[0] ?? null
}
