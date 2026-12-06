// Acciones de cada pestaña, agrupadas para que la UI las reciba en un solo objeto.
import type { InboxActions } from './inbox'
import type { DelegateActions } from './delegate'
import type { PlanActions } from './plans'
import type { ResultActions } from './results'
import type { PaneUiActions } from './pane-ui'

export type Features = {
  inbox: InboxActions
  plans: PlanActions
  results: ResultActions
  delegate: DelegateActions
  /** Intenciones solo de interfaz (filtros, divulgación, selección): sin efectos en agentes. */
  ui: PaneUiActions
}
