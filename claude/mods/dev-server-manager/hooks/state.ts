// Único punto de acceso a $.state. El motor exige que read/update usen átomos declarados en el mismo
// archivo: aquí viven los átomos y un par get/set por valor. La UI solo lee (leer durante el dibujo
// suscribe el redibujado); escriben el monitor y los handlers.
import { atom, read, update } from 'claude-code'
import type { StateDollar } from 'claude-code'
import type { Conflict, Draft, LogsView, Notice, PaneView, ProjectView, ServiceView } from '../types'

// Cambia el tag cuando cambie la forma de un valor: descarta lo que guardó una versión anterior.
const SHAPE = 'v1'

const projectAtom = atom({ plugin: 'dev-server-manager', key: 'project' } as const, null as ProjectView | null, { shape: SHAPE })
const servicesAtom = atom({ plugin: 'dev-server-manager', key: 'services' } as const, [] as ServiceView[], { shape: SHAPE })
const viewAtom = atom({ plugin: 'dev-server-manager', key: 'view' } as const, { name: 'services' } as PaneView, { shape: SHAPE })
const logsAtom = atom({ plugin: 'dev-server-manager', key: 'logs' } as const, null as LogsView, { shape: SHAPE })
const draftAtom = atom({ plugin: 'dev-server-manager', key: 'draft' } as const, null as Draft, { shape: SHAPE })
const conflictAtom = atom({ plugin: 'dev-server-manager', key: 'conflict' } as const, null as Conflict | null, { shape: SHAPE })
const noticeAtom = atom({ plugin: 'dev-server-manager', key: 'notice' } as const, null as Notice, { shape: SHAPE })
const busyAtom = atom({ plugin: 'dev-server-manager', key: 'busy' } as const, null as string | null)
const isPaneOpenAtom = atom({ plugin: 'dev-server-manager', key: 'isPaneOpen' } as const, false)
const nowAtom = atom({ plugin: 'dev-server-manager', key: 'now' } as const, 0)

type Change<T> = (value: T) => T

// Funciones declaradas (no arrows ni objetos): el motor solo sigue $ hacia declaraciones de función.

export function getProject($: StateDollar) {
  return read($, projectAtom)
}
export function setProject($: StateDollar, change: Change<ProjectView | null>) {
  return update($, projectAtom, change)
}

export function getServices($: StateDollar) {
  return read($, servicesAtom)
}
export function setServices($: StateDollar, change: Change<ServiceView[]>) {
  return update($, servicesAtom, change)
}

export function getView($: StateDollar) {
  return read($, viewAtom)
}
export function setView($: StateDollar, change: Change<PaneView>) {
  return update($, viewAtom, change)
}

export function getLogs($: StateDollar) {
  return read($, logsAtom)
}
export function setLogs($: StateDollar, change: Change<LogsView>) {
  return update($, logsAtom, change)
}

export function getDraft($: StateDollar) {
  return read($, draftAtom)
}
export function setDraft($: StateDollar, change: Change<Draft>) {
  return update($, draftAtom, change)
}

export function getConflict($: StateDollar) {
  return read($, conflictAtom)
}
export function setConflict($: StateDollar, change: Change<Conflict | null>) {
  return update($, conflictAtom, change)
}

export function getNotice($: StateDollar) {
  return read($, noticeAtom)
}
export function setNotice($: StateDollar, change: Change<Notice>) {
  return update($, noticeAtom, change)
}

export function getBusy($: StateDollar) {
  return read($, busyAtom)
}
export function setBusy($: StateDollar, change: Change<string | null>) {
  return update($, busyAtom, change)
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
