// Único punto de acceso a $.state. El motor exige que read/update usen átomos declarados en el
// mismo archivo; aquí viven los átomos y un par get/set por valor. La UI solo lee (leer durante el
// dibujo suscribe el redibujado); escriben el monitor y los handlers.
import { atom, read, update } from 'claude-code'
import type { StateDollar } from 'claude-code'
import type { Busy, Confirm, DiffView, Notice, PaneView, RepoSnapshot, Suggestion, SyncStatus } from '../types'

// Cambia el tag cuando cambie la forma de un valor: descarta lo que guardó una versión anterior.
const SHAPE = 'v1'

export const INITIAL_SYNC: SyncStatus = { phase: 'idle', lastFetchAt: null, nextFetchAt: 0, failures: 0, message: null }

const snapshotAtom = atom({ plugin: 'gitflow', key: 'snapshot' } as const, null as RepoSnapshot | null, { shape: SHAPE })
const syncAtom = atom({ plugin: 'gitflow', key: 'sync' } as const, INITIAL_SYNC, { shape: SHAPE })
const toggledAtom = atom({ plugin: 'gitflow', key: 'toggled' } as const, [] as string[], { shape: SHAPE })
const suggestionAtom = atom({ plugin: 'gitflow', key: 'suggestion' } as const, null as Suggestion | null, { shape: SHAPE })
const diffKeyAtom = atom({ plugin: 'gitflow', key: 'diffKey' } as const, null as string | null, { shape: SHAPE })
const draftAtom = atom({ plugin: 'gitflow', key: 'draft' } as const, null as string | null, { shape: SHAPE })
const isGeneratingAtom = atom({ plugin: 'gitflow', key: 'isGenerating' } as const, false)
const busyAtom = atom({ plugin: 'gitflow', key: 'busy' } as const, null as Busy, { shape: SHAPE })
const confirmAtom = atom({ plugin: 'gitflow', key: 'confirm' } as const, null as Confirm, { shape: SHAPE })
const noticeAtom = atom({ plugin: 'gitflow', key: 'notice' } as const, null as Notice, { shape: SHAPE })
const viewAtom = atom({ plugin: 'gitflow', key: 'view' } as const, 'summary' as PaneView, { shape: SHAPE })
const diffAtom = atom({ plugin: 'gitflow', key: 'diff' } as const, null as DiffView, { shape: SHAPE })
const focusHintAtom = atom({ plugin: 'gitflow', key: 'focusHint' } as const, null as string | null)
const isPaneOpenAtom = atom({ plugin: 'gitflow', key: 'isPaneOpen' } as const, false)
const nowAtom = atom({ plugin: 'gitflow', key: 'now' } as const, 0)

type Change<T> = (value: T) => T

// Funciones declaradas (no arrows ni objetos): el motor solo sigue $ hacia declaraciones de función.

export function getSnapshot($: StateDollar) {
  return read($, snapshotAtom)
}
export function setSnapshot($: StateDollar, change: Change<RepoSnapshot | null>) {
  return update($, snapshotAtom, change)
}

export function getSync($: StateDollar) {
  return read($, syncAtom)
}
export function setSync($: StateDollar, change: Change<SyncStatus>) {
  return update($, syncAtom, change)
}

export function getToggled($: StateDollar) {
  return read($, toggledAtom)
}
export function setToggled($: StateDollar, change: Change<string[]>) {
  return update($, toggledAtom, change)
}

export function getSuggestion($: StateDollar) {
  return read($, suggestionAtom)
}
export function setSuggestion($: StateDollar, change: Change<Suggestion | null>) {
  return update($, suggestionAtom, change)
}

export function getDiffKey($: StateDollar) {
  return read($, diffKeyAtom)
}
export function setDiffKey($: StateDollar, change: Change<string | null>) {
  return update($, diffKeyAtom, change)
}

export function getDraft($: StateDollar) {
  return read($, draftAtom)
}
export function setDraft($: StateDollar, change: Change<string | null>) {
  return update($, draftAtom, change)
}

export function getIsGenerating($: StateDollar) {
  return read($, isGeneratingAtom)
}
export function setIsGenerating($: StateDollar, change: Change<boolean>) {
  return update($, isGeneratingAtom, change)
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

export function getView($: StateDollar) {
  return read($, viewAtom)
}
export function setView($: StateDollar, change: Change<PaneView>) {
  return update($, viewAtom, change)
}

export function getDiff($: StateDollar) {
  return read($, diffAtom)
}
export function setDiff($: StateDollar, change: Change<DiffView>) {
  return update($, diffAtom, change)
}

export function getFocusHint($: StateDollar) {
  return read($, focusHintAtom)
}
export function setFocusHint($: StateDollar, change: Change<string | null>) {
  return update($, focusHintAtom, change)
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
