// Panel completo: cuatro áreas (cabecera, pestañas, contenido, pie) sin marco propio (lo pone el motor).
// El layout se elige solo con el tamaño real del cuerpo (layout.ts); el contenido ocupa todas las filas libres.
import type { EngineInterface } from 'claude-code'
import type { Tab } from '../../types'
import type { Actions } from '../actions'
import type { Features } from '../features'
import type { Viewport } from '../features/pane-ui'
import { VERSION } from '../runtime'
import { bottomArea, footer, header, infoView, outputView, tabsRow } from './chrome'
import { pickLayout, type Dims } from './layout'
import { loadViewModel } from './model'
import type { Palette } from './palette'
import type { Ctx, Tree, Ui } from './sections'
import { agentsView } from './views/agents'
import { activityView } from './views/activity'
import { delegateView } from './views/delegate'
import { inboxView } from './views/inbox'
import { plansView } from './views/plans'
import { resultsView } from './views/results'

/** Vistas de cada pestaña; las que aún no tienen vista muestran un aviso. */
export type TabViews = Partial<Record<Tab, (ctx: Ctx) => Tree>>

const VIEWS: TabViews = { agents: agentsView, inbox: inboxView, plans: plansView, results: resultsView, activity: activityView, delegate: delegateView }

export async function renderPane($: EngineInterface, ui: Ui, dims: Dims, p: Palette, act: Actions, fx: Features, viewport: Viewport) {
  const { Box, Text } = ui
  const vm = await loadViewModel($)
  const tier = pickLayout(dims)
  const ctx: Ctx = { ui, p, vm, act, fx, pui: vm.paneUi, cols: Math.max(10, dims.cols), rows: dims.rows, tier, viewport, version: VERSION }

  // Salida de texto o información: visores a pantalla completa (la confirmación o el borrador siguen visibles).
  const viewer = outputView(ctx) ?? (vm.paneUi.isInfoOpen ? infoView(ctx) : null)
  const view = VIEWS[vm.tab]
  const body = viewer
    ? <Box flexDirection="column">{viewer}{bottomArea(ctx)}</Box>
    : view ? view(ctx) : <Text color={p.muted}>Not available yet.</Text>

  return (
    <Box flexDirection="column">
      {header(ctx)}
      {tabsRow(ctx)}
      {body}
      {tier === 'compact' ? null : footer(ctx)}
    </Box>
  )
}
