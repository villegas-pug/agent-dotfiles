// Agent Control Center: supervisa y opera agentes de Herdr desde Claude Code. Este módulo solo cablea
// eventos con los componentes; la lógica vive en herdr/, domain/, sources/, orchestration/ y ui/.
import type { Register } from 'claude-code'
import { createActions, type Actions } from './actions'
import type { Features } from './features'
import { registerInbox } from './features/inbox'
import { registerDelegate } from './features/delegate'
import { createPaneUi, type Viewport } from './features/pane-ui'
import { registerPlans } from './features/plans'
import { registerResults } from './features/results'
import { createMonitor, type Monitor } from './monitor'
import { createRuntime, PANE_ID, readOptions, type Runtime } from './runtime'
import { getIsPaneOpen, getSnapshot } from './state'
import { renderBand } from './ui/band'
import { paletteFor } from './ui/palette'
import { renderPane } from './ui/pane'
import type { Ui } from './ui/sections'

export const register: Register = (on, options) => {
  const settings = readOptions(options)
  // 'auto' sigue el tema de Claude Code (se resuelve en session.start); dark mientras tanto.
  let palette = paletteFor(settings.palette === 'light' ? 'light' : 'dark')
  let runtime: Runtime | null = null
  let monitor: Monitor | null = null
  let actions: Actions | null = null
  let features: Features | null = null
  // Filas de lista del último dibujo: la vista las escribe y las teclas las leen (memoria, no estado).
  const viewport: Viewport = { listRows: 10 }

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'acc', description: 'Abre o cierra el panel de Agent Control Center (agentes de Herdr)' })
    monitor?.stop()
    monitor = null
    actions = null
    features = null
    runtime = null
    // Sesiones sin interfaz (claude -p, SDK): sin sondeo.
    if (!e.isInteractive) return next(e)

    if (settings.palette === 'auto') {
      try {
        const theme = await $.settings.read({ key: 'theme' })
        palette = paletteFor(typeof theme === 'string' && theme.includes('light') ? 'light' : 'dark')
      } catch {
        // Sin lectura de settings: se mantiene la paleta oscura.
      }
    }
    const rt = await createRuntime($, settings)
    runtime = rt
    // Fuera de Herdr no hay nada que supervisar: el comando lo explica.
    if (!rt.isInsideHerdr) return next(e)
    monitor = createMonitor($, rt)
    actions = createActions($, rt, monitor)
    features = {
      inbox: registerInbox($, rt, actions),
      plans: registerPlans($, rt, actions),
      results: registerResults($, rt, actions),
      delegate: registerDelegate($, rt, actions),
      ui: createPaneUi($, actions, viewport),
    }
    const started = monitor
    // El primer sondeo corre en segundo plano: no retrasa el primer prompt.
    void started.start().catch(() => undefined)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    monitor?.stop()
    return next(e)
  })

  on('command.run', { command: 'acc' }, async $ => {
    if (!runtime?.isInsideHerdr || !actions) return { text: 'Agent Control Center: this session is not running inside a Herdr pane.' }
    if (await getIsPaneOpen($)) {
      await actions.closePane()
      return { text: 'Agent Control Center: compact mode.' }
    }
    // $.ui.open con el $ del comando: el motor la atribuye al usuario y la coloca a cualquier ancho.
    const isOpen = await actions.afterOpen(await $.ui.open({ id: PANE_ID, title: 'Agent Control Center', focus: true }))
    return { text: isOpen ? 'Agent Control Center: panel opened.' : 'Agent Control Center: the panel could not be placed.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => {
    const ui = $.ui.resolve(e) as Ui
    if (!actions || !features) {
      const { Text } = ui
      return <Text color={palette.muted}>Agent Control Center is starting…</Text>
    }
    // Tamaño real del cuerpo: el layout (compact, standard o expanded) se elige solo con él.
    return renderPane($, ui, { cols: e.props.bodyColumns, rows: e.props.scroll.bodyRows }, palette, actions, features, viewport)
  })

  // Teclado: las flechas y Re Pág/Av Pág mueven la selección de la lista (Tab y las teclas rápidas siguen igual).
  // Con un visor abierto, un borrador, una confirmación o la búsqueda, la tecla sigue su curso normal.
  on('ui.key', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    if (!features || e.ctrl || e.meta || e.shift) return next(e)
    const page = features.ui.page()
    const by = e.key === 'up' ? -1 : e.key === 'down' ? 1 : e.key === 'pageup' ? -page : e.key === 'pagedown' ? page : e.key === 'home' ? -100_000 : e.key === 'end' ? 100_000 : 0
    if (by === 0 || !(await features.ui.canNavigate())) return next(e)
    await features.ui.moveSelection(by)
    return {}
  }).catch(($, e, next) => next(e))

  // Rueda: mueve la selección mientras el árbol cabe en el cuerpo; si el contenido lo desborda, desplaza el motor.
  on('ui.scroll', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    if (!features || e.by === 0 || e.contentRows > e.bodyRows || !(await features.ui.canNavigate())) return next(e)
    await features.ui.moveSelection(Math.max(-3, Math.min(3, e.by)))
    return {}
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Leer el snapshot antes de cualquier retorno suscribe el redibujado: el primer dibujo ocurre con
    // `actions` aún nulo y sin esta lectura la banda no reaparecería al llegar el primer sondeo.
    await getSnapshot($)
    if (!actions || e.props.hasSurvey || (await getIsPaneOpen($))) return next(e)
    const tree = await renderBand($, $.ui.resolve(e) as Ui, e.props.bodyColumns, palette, actions)
    return tree ?? next(e)
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE_ID) await actions?.markClosed()
    return result
  }).catch(($, e, next) => next(e))
}
