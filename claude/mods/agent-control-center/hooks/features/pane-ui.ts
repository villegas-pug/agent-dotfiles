// Intenciones solo de interfaz: filtros, búsqueda, orden, divulgación, menús, visor ampliado y movimiento de la
// selección. Ninguna toca agentes ni dispara efectos (eso sigue en actions.ts y features/*): aquí no hay
// confirmaciones porque no hay nada que confirmar.
// Funciones declaradas (no arrows): el motor solo sigue `$` hacia declaraciones de función.
import type { EngineInterface } from 'claude-code'
import type { ActivityKind, PaneUi, Snapshot, StateFilter, Tab } from '../../types'
import { activityKey, activityRows } from '../domain/activity-list'
import { buildRows, cycle, FILTER_ORDER, harnessOptions, nextOf, SORT_ORDER, visibleRows, workspaceOptions } from '../domain/agent-list'
import { resultKey } from '../domain/results'
import type { Actions } from '../actions'
import { getConfirm, getDraft, getOutput, getPaneUi, getSelected, getSnapshot, getTab, setNotice, setPaneUi } from '../state'
import { windowOf } from '../ui/window'

/** Filas de lista del último dibujo: lo escribe la vista y lo leen las teclas (página, ventana). Memoria, no estado. */
export type Viewport = { listRows: number }

/** Pestañas cuyo detalle nace abierto: en Inbox el detalle es el propósito de la pestaña. */
export const DETAIL_DEFAULT: Partial<Record<Tab, boolean>> = { inbox: true }

export function isDetailOpen(ui: PaneUi, tab: Tab): boolean {
  return ui.detailOpen[tab] ?? DETAIL_DEFAULT[tab] ?? false
}

const NO_LINKS = { requests: [], plans: [], results: [] } as const

/** Claves de la lista visible de una pestaña, en el orden en que se dibuja. */
export function tabKeys(tab: Tab, snap: Snapshot, ui: PaneUi): string[] {
  switch (tab) {
    case 'agents': {
      const links = { requests: snap.requests, plans: snap.plans, results: snap.results }
      return visibleRows(buildRows(snap.agents, links, snap.activity), ui).map(row => row.key)
    }
    case 'inbox': return snap.requests.map(request => request.id)
    case 'plans': return snap.plans.map(doc => doc.key)
    case 'results': return snap.results.map(resultKey)
    case 'activity': return activityRows(snap.activity, ui.activityKind).map(activityKey)
    case 'delegate': return []
  }
}

export function createPaneUi($: EngineInterface, act: Actions, viewport: Viewport) {
  async function patch(change: (ui: PaneUi) => PaneUi): Promise<void> {
    await setPaneUi($, change)
  }

  /** Cambia lo que filtra una lista: la ventana vuelve arriba. */
  async function patchList(tab: Tab, change: (ui: PaneUi) => PaneUi): Promise<void> {
    await setPaneUi($, ui => {
      const next = change(ui)
      return { ...next, offset: { ...next.offset, [tab]: 0 } }
    })
  }

  async function setFilter(filter: StateFilter): Promise<void> {
    await patchList('agents', ui => ({ ...ui, filter }))
  }

  async function cycleFilter(): Promise<void> {
    await patchList('agents', ui => ({ ...ui, filter: nextOf(FILTER_ORDER, ui.filter) }))
  }

  async function cycleSort(): Promise<void> {
    await patchList('agents', ui => ({ ...ui, sort: nextOf(SORT_ORDER, ui.sort) }))
  }

  async function setActivityKind(activityKind: ActivityKind): Promise<void> {
    await patchList('activity', ui => ({ ...ui, activityKind }))
  }

  async function cycleHarness(): Promise<void> {
    const snap = await getSnapshot($)
    const options = harnessOptions(buildRows(snap?.agents ?? [], NO_LINKS, []))
    await patchList('agents', ui => ({ ...ui, harness: cycle(options, ui.harness) }))
  }

  async function cycleWorkspace(): Promise<void> {
    const snap = await getSnapshot($)
    const options = workspaceOptions(buildRows(snap?.agents ?? [], NO_LINKS, []))
    await patchList('agents', ui => ({ ...ui, workspace: cycle(options, ui.workspace) }))
  }

  async function setQuery(query: string): Promise<void> {
    await patchList('agents', ui => ({ ...ui, query }))
  }

  /** Abre o cierra la búsqueda; al cerrar se limpia el filtro. */
  async function toggleSearch(): Promise<void> {
    await patchList('agents', ui => ({ ...ui, isSearching: !ui.isSearching, query: ui.isSearching ? '' : ui.query }))
  }

  async function toggleDetail(tab: Tab): Promise<void> {
    await patch(ui => ({ ...ui, detailOpen: { ...ui.detailOpen, [tab]: !isDetailOpen(ui, tab) }, menu: null }))
  }

  async function toggleSection(key: string): Promise<void> {
    await patch(ui => ({ ...ui, sections: { ...ui.sections, [key]: !ui.sections[key] } }))
  }

  async function toggleMenu(owner: string): Promise<void> {
    await patch(ui => ({ ...ui, menu: ui.menu === owner ? null : owner }))
  }

  async function closeMenu(): Promise<void> {
    await patch(ui => ({ ...ui, menu: null }))
  }

  async function toggleInfo(): Promise<void> {
    await patch(ui => ({ ...ui, isInfoOpen: !ui.isInfoOpen }))
  }

  async function zoom(tab: Tab | null): Promise<void> {
    await patch(ui => ({ ...ui, zoom: tab, menu: null }))
  }

  async function dismissNotice(): Promise<void> {
    await setNotice($, () => null)
  }

  /** Navega a otra pestaña con un elemento seleccionado (nunca ejecuta nada en el destino). */
  async function goTo(tab: Tab, key: string): Promise<void> {
    await act.showTab(tab)
    await act.select(tab, key)
    await patch(ui => ({ ...ui, menu: null, zoom: null }))
  }

  /**
   * Mueve la selección `by` posiciones (negativo = hacia arriba) y deja la ventana siguiéndola.
   * No actúa si hay una confirmación o un borrador abiertos: las flechas son del campo de texto.
   */
  async function moveSelection(by: number): Promise<void> {
    if ((await getConfirm($)) || (await getDraft($))) return
    const snap = await getSnapshot($)
    if (!snap) return
    const ui = await getPaneUi($)
    const tab = await getTab($)
    const selected = await getSelected($)
    const keys = tabKeys(tab, snap, ui)
    if (keys.length === 0) return
    const at = Math.max(0, keys.indexOf(selected[tab] ?? ''))
    const next = Math.max(0, Math.min(keys.length - 1, at + by))
    const key = keys[next]
    if (key === undefined) return
    await act.select(tab, key)
    const start = windowOf(keys.length, viewport.listRows, next, ui.offset[tab] ?? 0).start
    await patch(current => ({ ...current, offset: { ...current.offset, [tab]: start } }))
  }

  /**
   * Si las flechas y la rueda pueden mover la selección de la lista: no en Delegate, ni con un visor abierto
   * (ahí desplazan el visor), ni con una confirmación, un borrador o la búsqueda en curso (son del campo de texto).
   */
  async function canNavigate(): Promise<boolean> {
    if ((await getTab($)) === 'delegate') return false
    if ((await getConfirm($)) || (await getDraft($)) || (await getOutput($))) return false
    const ui = await getPaneUi($)
    return ui.zoom === null && !ui.isInfoOpen && !ui.isSearching
  }

  function page(): number {
    return Math.max(1, viewport.listRows - 1)
  }

  return {
    setFilter,
    cycleFilter,
    cycleSort,
    cycleHarness,
    cycleWorkspace,
    setQuery,
    toggleSearch,
    setActivityKind,
    toggleDetail,
    toggleSection,
    toggleMenu,
    closeMenu,
    toggleInfo,
    zoom,
    dismissNotice,
    goTo,
    moveSelection,
    canNavigate,
    page,
  }
}

export type PaneUiActions = ReturnType<typeof createPaneUi>
