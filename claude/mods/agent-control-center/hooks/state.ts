// Único punto de acceso a $.state. El motor exige que read/update usen átomos declarados en el
// mismo archivo; aquí viven los átomos y un par get/set por valor. La UI solo lee (leer durante el
// dibujo suscribe el redibujado); escriben el monitor y los handlers.
import { atom, read, update } from 'claude-code'
import type { StateDollar } from 'claude-code'
import type { Busy, Confirm, DelegateForm, Draft, Notice, Output, PaneUi, PlanView, Snapshot, Tab } from '../types'

// Cambia el tag cuando cambie la forma de un valor: descarta lo que guardó una versión anterior.
const SHAPE = 'v1'

const snapshotAtom = atom({ plugin: 'agent-control-center', key: 'snapshot' } as const, null as Snapshot | null, { shape: SHAPE })
const tabAtom = atom({ plugin: 'agent-control-center', key: 'tab' } as const, 'agents' as Tab, { shape: SHAPE })
const selectedAtom = atom({ plugin: 'agent-control-center', key: 'selected' } as const, {} as Record<string, string>, { shape: SHAPE })
const busyAtom = atom({ plugin: 'agent-control-center', key: 'busy' } as const, null as Busy, { shape: SHAPE })
const confirmAtom = atom({ plugin: 'agent-control-center', key: 'confirm' } as const, null as Confirm, { shape: SHAPE })
const noticeAtom = atom({ plugin: 'agent-control-center', key: 'notice' } as const, null as Notice, { shape: SHAPE })
const draftAtom = atom({ plugin: 'agent-control-center', key: 'draft' } as const, null as Draft, { shape: SHAPE })
const planViewAtom = atom({ plugin: 'agent-control-center', key: 'planView' } as const, null as PlanView, { shape: SHAPE })
const outputAtom = atom({ plugin: 'agent-control-center', key: 'output' } as const, null as Output, { shape: SHAPE })
export const EMPTY_FORM: DelegateForm = { objective: '', strategy: 'Auto', agents: [], selected: 0, harnesses: {}, review: null, error: null }
const delegateAtom = atom({ plugin: 'agent-control-center', key: 'delegate' } as const, EMPTY_FORM, { shape: SHAPE })
export const EMPTY_PANE_UI: PaneUi = {
  filter: 'all',
  harness: null,
  workspace: null,
  query: '',
  isSearching: false,
  sort: 'priority',
  activityKind: 'all',
  detailOpen: {},
  sections: {},
  menu: null,
  isInfoOpen: false,
  zoom: null,
  offset: {},
}
const paneUiAtom = atom({ plugin: 'agent-control-center', key: 'paneUi' } as const, EMPTY_PANE_UI, { shape: SHAPE })
const isPaneOpenAtom = atom({ plugin: 'agent-control-center', key: 'isPaneOpen' } as const, false)
const nowAtom = atom({ plugin: 'agent-control-center', key: 'now' } as const, 0)

type Change<T> = (value: T) => T

// Funciones declaradas (no arrows ni objetos): el motor solo sigue $ hacia declaraciones de función.

export function getSnapshot($: StateDollar) {
  return read($, snapshotAtom)
}
export function setSnapshot($: StateDollar, change: Change<Snapshot | null>) {
  return update($, snapshotAtom, change)
}

export function getTab($: StateDollar) {
  return read($, tabAtom)
}
export function setTab($: StateDollar, change: Change<Tab>) {
  return update($, tabAtom, change)
}

export function getSelected($: StateDollar) {
  return read($, selectedAtom)
}
export function setSelected($: StateDollar, change: Change<Record<string, string>>) {
  return update($, selectedAtom, change)
}

export function getBusy($: StateDollar) {
  return read($, busyAtom)
}
export function setBusy($: StateDollar, change: Change<Busy>) {
  return update($, busyAtom, change)
}

export function getConfirm($: StateDollar) {
  return read($, confirmAtom)
}
export function setConfirm($: StateDollar, change: Change<Confirm>) {
  return update($, confirmAtom, change)
}

export function getNotice($: StateDollar) {
  return read($, noticeAtom)
}
export function setNotice($: StateDollar, change: Change<Notice>) {
  return update($, noticeAtom, change)
}

export function getDraft($: StateDollar) {
  return read($, draftAtom)
}
export function setDraft($: StateDollar, change: Change<Draft>) {
  return update($, draftAtom, change)
}

export function getPlanView($: StateDollar) {
  return read($, planViewAtom)
}
export function setPlanView($: StateDollar, change: Change<PlanView>) {
  return update($, planViewAtom, change)
}

export function getOutput($: StateDollar) {
  return read($, outputAtom)
}
export function setOutput($: StateDollar, change: Change<Output>) {
  return update($, outputAtom, change)
}

export function getIsPaneOpen($: StateDollar) {
  return read($, isPaneOpenAtom)
}
export function setIsPaneOpen($: StateDollar, change: Change<boolean>) {
  return update($, isPaneOpenAtom, change)
}

export function getNow($: StateDollar) {
  return read($, nowAtom)
}
export function setNow($: StateDollar, change: Change<number>) {
  return update($, nowAtom, change)
}

export function getPaneUi($: StateDollar) {
  return read($, paneUiAtom)
}
export function setPaneUi($: StateDollar, change: Change<PaneUi>) {
  return update($, paneUiAtom, change)
}

export function getDelegate($: StateDollar) {
  return read($, delegateAtom)
}
export function setDelegate($: StateDollar, change: Change<DelegateForm>) {
  return update($, delegateAtom, change)
}
