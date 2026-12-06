// Intenciones solo de interfaz: filtro, colapso de workspaces, visor y movimiento de la selección.
// Ninguna toca agentes ni dispara efectos (eso vive en actions.ts): aquí no hay confirmaciones porque no hay nada que confirmar.
// Funciones declaradas (no arrows): el motor solo sigue `$` hacia declaraciones de función.
import type { EngineInterface } from 'claude-code'
import type { Filter, PaneUi } from '../types'
import { agentEntries } from './domain/agent-tree'
import type { Actions } from './actions'
import { getConfirm, getDraft, getOutput, getPaneUi, getSelected, getSnapshot, setPaneUi } from './state'
import { windowOf } from './ui/window'

/** Filas de lista del último dibujo: lo escribe la vista y lo leen las teclas (página, ventana). Memoria, no estado. */
export type Viewport = { listRows: number }

export function createNavigation($: EngineInterface, act: Actions, viewport: Viewport) {
  async function patch(change: (ui: PaneUi) => PaneUi): Promise<void> {
    await setPaneUi($, change)
  }

  /** Cambia el filtro: la ventana de la lista vuelve arriba. */
  async function setFilter(filter: Filter): Promise<void> {
    await patch(ui => ({ ...ui, filter, offset: 0 }))
  }

  /** Colapsa o expande un workspace. La selección no cambia (salvo que el colapso oculte al agente seleccionado). */
  async function toggleGroup(workspaceId: string): Promise<void> {
    await patch(ui => ({ ...ui, collapsed: { ...ui.collapsed, [workspaceId]: !ui.collapsed[workspaceId] } }))
  }

  async function openReview(): Promise<void> {
    await patch(ui => ({ ...ui, isReviewing: true }))
  }

  async function closeReview(): Promise<void> {
    await patch(ui => ({ ...ui, isReviewing: false }))
  }

  /**
   * Mueve la selección `by` agentes (negativo = hacia arriba) y deja la ventana siguiéndola.
   * No actúa si hay una confirmación o un borrador abiertos: las flechas son del campo de texto.
   */
  async function moveSelection(by: number): Promise<void> {
    if ((await getConfirm($)) || (await getDraft($))) return
    const snap = await getSnapshot($)
    if (!snap) return
    const ui = await getPaneUi($)
    const entries = agentEntries(snap, ui)
    const agents = entries.filter(entry => entry.kind === 'agent')
    if (agents.length === 0) return
    const selected = await getSelected($)
    const at = Math.max(0, agents.findIndex(entry => entry.key === selected))
    const target = agents[Math.max(0, Math.min(agents.length - 1, at + by))]
    if (!target) return
    await act.select(target.key)
    const anchor = entries.findIndex(entry => entry.key === target.key)
    const start = windowOf(entries.length, viewport.listRows, anchor, ui.offset).start
    await patch(current => ({ ...current, offset: start }))
  }

  /** Si las flechas y la rueda pueden mover la selección: no con un visor, una confirmación o un borrador abiertos. */
  async function canNavigate(): Promise<boolean> {
    if ((await getConfirm($)) || (await getDraft($)) || (await getOutput($))) return false
    return !(await getPaneUi($)).isReviewing
  }

  function page(): number {
    return Math.max(1, viewport.listRows - 1)
  }

  return { setFilter, toggleGroup, openReview, closeReview, moveSelection, canNavigate, page }
}

export type Navigation = ReturnType<typeof createNavigation>
