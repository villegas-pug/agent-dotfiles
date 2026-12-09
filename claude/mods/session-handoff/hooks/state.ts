// Único punto de acceso a $.state. El motor exige que read/update usen átomos declarados en el
// mismo archivo; aquí viven los átomos y un par get/set por valor. La UI solo lee (leer durante el
// dibujo suscribe el redibujado); escriben los handlers.
import { atom, read, update } from 'claude-code'
import type { StateDollar } from 'claude-code'
import type { Confirm, Drift, HandoffRow, Notice, PaneView, Preview } from '../types'

// Cambia el tag cuando cambie la forma de un valor: descarta lo que guardó una versión anterior.
const SHAPE = 'v1'

const rowsAtom = atom({ plugin: 'session-handoff', key: 'rows' } as const, [] as HandoffRow[], { shape: SHAPE })
const selectedAtom = atom({ plugin: 'session-handoff', key: 'selected' } as const, null as string | null, { shape: SHAPE })
const driftAtom = atom({ plugin: 'session-handoff', key: 'drift' } as const, null as Drift | null, { shape: SHAPE })
const viewAtom = atom({ plugin: 'session-handoff', key: 'view' } as const, 'list' as PaneView, { shape: SHAPE })
const previewAtom = atom({ plugin: 'session-handoff', key: 'preview' } as const, null as Preview | null, { shape: SHAPE })
const confirmAtom = atom({ plugin: 'session-handoff', key: 'confirm' } as const, null as Confirm, { shape: SHAPE })
const noticeAtom = atom({ plugin: 'session-handoff', key: 'notice' } as const, null as Notice, { shape: SHAPE })
const busyAtom = atom({ plugin: 'session-handoff', key: 'busy' } as const, null as string | null, { shape: SHAPE })
const currentAtom = atom({ plugin: 'session-handoff', key: 'current' } as const, null as { branch: string | null; head: string | null } | null, { shape: SHAPE })
const isPaneOpenAtom = atom({ plugin: 'session-handoff', key: 'isPaneOpen' } as const, false)
const isContextHighAtom = atom({ plugin: 'session-handoff', key: 'isContextHigh' } as const, false)
const nowAtom = atom({ plugin: 'session-handoff', key: 'now' } as const, 0)

type Change<T> = (value: T) => T

// Funciones declaradas (no arrows ni objetos): el motor solo sigue $ hacia declaraciones de función.

export function getRows($: StateDollar) {
  return read($, rowsAtom)
}
export function setRows($: StateDollar, change: Change<HandoffRow[]>) {
  return update($, rowsAtom, change)
}

export function getSelected($: StateDollar) {
  return read($, selectedAtom)
}
export function setSelected($: StateDollar, change: Change<string | null>) {
  return update($, selectedAtom, change)
}

export function getDrift($: StateDollar) {
  return read($, driftAtom)
}
export function setDrift($: StateDollar, change: Change<Drift | null>) {
  return update($, driftAtom, change)
}

export function getView($: StateDollar) {
  return read($, viewAtom)
}
export function setView($: StateDollar, change: Change<PaneView>) {
  return update($, viewAtom, change)
}

export function getPreview($: StateDollar) {
  return read($, previewAtom)
}
export function setPreview($: StateDollar, change: Change<Preview | null>) {
  return update($, previewAtom, change)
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

export function getBusy($: StateDollar) {
  return read($, busyAtom)
}
export function setBusy($: StateDollar, change: Change<string | null>) {
  return update($, busyAtom, change)
}

export function getCurrent($: StateDollar) {
  return read($, currentAtom)
}
export function setCurrent($: StateDollar, change: Change<{ branch: string | null; head: string | null } | null>) {
  return update($, currentAtom, change)
}

export function getIsPaneOpen($: StateDollar) {
  return read($, isPaneOpenAtom)
}
export function setIsPaneOpen($: StateDollar, change: Change<boolean>) {
  return update($, isPaneOpenAtom, change)
}

export function getIsContextHigh($: StateDollar) {
  return read($, isContextHighAtom)
}
export function setIsContextHigh($: StateDollar, change: Change<boolean>) {
  return update($, isContextHighAtom, change)
}

export function getNow($: StateDollar) {
  return read($, nowAtom)
}
export function setNow($: StateDollar, change: Change<number>) {
  return update($, nowAtom, change)
}
