// Session Handoff: preserva y transfiere contexto técnico entre sesiones de Claude Code.
// Este módulo solo cablea eventos con los componentes; la lógica vive en actions.ts, build.ts,
// extract/, git/, store/, summarize/ y ui/.
import type { Register } from 'claude-code'
import { createActions, type Actions } from './actions'
import { checkContext, type AlertState } from './alert'
import { saveCheckpoint, type CheckpointMemo } from './checkpoint'
import { resolveProject } from './project'
import { PANE_ID, readOptions, type Runtime } from './runtime'
import { getIsPaneOpen, setIsContextHigh } from './state'
import { renderBand } from './ui/band'
import { renderPane } from './ui/pane'
import { paletteFor } from './ui/palette'
import type { Ui } from './ui/sections'

export const register: Register = (on, options) => {
  const settings = readOptions(options)
  // 'auto' sigue el tema de Claude Code (se resuelve en session.start); dark mientras tanto.
  let palette = paletteFor(settings.palette === 'light' ? 'light' : 'dark')
  let runtime: Runtime | null = null
  let actions: Actions | null = null
  const alert: AlertState = { isAlerted: false }
  const memo: CheckpointMemo = { tuple: null }

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'handoff', description: 'Abre o cierra el panel de Session Handoff (guardar y retomar contexto)' })
    actions = null
    runtime = null
    alert.isAlerted = false
    memo.tuple = null
    await setIsContextHigh($, () => false)
    // Sesiones sin interfaz (claude -p, SDK): sin panel, avisos ni checkpoints.
    if (!e.isInteractive) return next(e)

    if (settings.palette === 'auto') {
      try {
        const theme = await $.settings.read({ key: 'theme' })
        palette = paletteFor(typeof theme === 'string' && theme.includes('light') ? 'light' : 'dark')
      } catch {
        // Sin lectura de settings: se mantiene la paleta oscura.
      }
    }
    const rt: Runtime = { options: settings, project: null, cwd: e.cwd }
    runtime = rt
    actions = createActions($, rt)
    // La detección del proyecto corre en segundo plano: no retrasa el primer prompt.
    void resolveProject($).then(project => {
      rt.project = project
      // La banda muestra los handoffs desde el arranque, sin esperar a abrir el panel.
      return actions?.refresh()
    }).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'handoff' }, async $ => {
    if (!actions || !runtime) return { text: 'Session Handoff: not available in this session.' }
    if (!runtime.project) return { text: 'Session Handoff: detecting the project, try again in a moment.' }
    if (await getIsPaneOpen($)) {
      await actions.closePane()
      return { text: 'Session Handoff: panel closed.' }
    }
    // $.ui.open con el $ del comando: el motor la atribuye al usuario y la coloca a cualquier ancho.
    const isOpen = await actions.afterOpen(await $.ui.open({ id: PANE_ID, title: 'Session Handoff', focus: true }))
    return { text: isOpen ? 'Session Handoff: panel opened.' : 'Session Handoff: the panel could not be placed.' }
  })

  // Aviso de contexto y checkpoint: solo al terminar un turno del hilo principal, sin timers.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && runtime) {
      const rt = runtime
      await checkContext($, rt, alert).catch(() => undefined)
      const saved = await saveCheckpoint($, rt, memo).catch(() => null)
      await actions?.applyTurn(saved).catch(() => undefined)
    }
    return result
  }).catch(($, e, next) => next(e))

  // Antes de perder el detalle de la conversación queda un puntero de recuperación.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && runtime) await saveCheckpoint($, runtime, memo).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: 'session-handoff' }, async ($, e) => {
    const ui = $.ui.resolve(e) as Ui
    if (!actions || !runtime?.project) {
      const { Text } = ui
      return <Text color={palette.muted}>Session Handoff is starting…</Text>
    }
    return renderPane($, ui, e.props.bodyColumns, palette, actions, runtime.project.label)
  })

  // Banda compacta sobre el prompt (una fila por plugin; convive con la de GitFlow).
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!actions || !runtime?.project || e.props.hasSurvey || (await getIsPaneOpen($))) return next(e)
    return (await renderBand($, $.ui.resolve(e) as Ui, e.props.bodyColumns, palette, actions)) ?? next(e)
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE_ID) await actions?.markClosed()
    return result
  }).catch(($, e, next) => next(e))
}
