// GitFlow: asistente Git en la terminal de Claude Code. Este módulo solo cablea eventos con los
// componentes; la lógica vive en git/, domain/, ai/, monitor.ts, actions.ts y ui/.
import type { Register } from 'claude-code'
import type { RepoSnapshot } from '../types'
import { createActions, type Actions } from './actions'
import { detectRepo } from './git/snapshot'
import { createMonitor, type Monitor } from './monitor'
import { PANE_ID, readOptions, type Runtime } from './runtime'
import { getIsPaneOpen, setFocusHint } from './state'
import { renderBand } from './ui/band'
import { renderPane } from './ui/pane'
import { paletteFor } from './ui/palette'
import type { Ui } from './ui/sections'

// Herramientas tras las que el working tree puede haber cambiado.
const MUTATING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'])

export const register: Register = (on, options) => {
  const settings = readOptions(options)
  // 'auto' sigue el tema de Claude Code (se resuelve en session.start); dark mientras tanto.
  let palette = paletteFor(settings.palette === 'light' ? 'light' : 'dark')
  let runtime: Runtime | null = null
  let monitor: Monitor | null = null
  let actions: Actions | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'gitflow', description: 'Abre o cierra el panel de GitFlow (asistente Git)' })
    monitor?.stop()
    monitor = null
    actions = null
    runtime = null
    // Sesiones sin interfaz (claude -p, SDK): ni polling ni fetch en segundo plano.
    if (!e.isInteractive) return next(e)

    if (settings.palette === 'auto') {
      try {
        const theme = await $.settings.read({ key: 'theme' })
        palette = paletteFor(typeof theme === 'string' && theme.includes('light') ? 'light' : 'dark')
      } catch {
        // Sin lectura de settings: se mantiene la paleta oscura.
      }
    }
    const rt: Runtime = { repo: null, options: settings }
    runtime = rt

    /** Notificaciones discretas (barra inferior) ante cambios remotos o commits sin publicar. */
    const notifyChange = (snap: RepoSnapshot, previous: RepoSnapshot | null): void => {
      if (previous && snap.behind > previous.behind) {
        $.ui.toast(`GitFlow: ↓${snap.behind} incoming on ${snap.branch ?? 'HEAD'} — pull recommended`, { place: 'bar', key: 'gitflow-remote' })
      } else if (previous && previous.ahead === 0 && snap.ahead > 0 && snap.files.length === 0) {
        $.ui.toast(`GitFlow: ↑${snap.ahead} commit${snap.ahead === 1 ? '' : 's'} ready to push`, { place: 'bar', key: 'gitflow-local', priority: 'low' })
      }
      void getIsPaneOpen($).then(isOpen => {
        if (isOpen) actions?.scheduleDiffKey()
      })
    }

    monitor = createMonitor($, rt, notifyChange)
    actions = createActions($, rt, monitor)
    const started = monitor
    // La detección corre en segundo plano: no retrasa el primer prompt.
    void (async () => {
      rt.repo = await detectRepo($, e.cwd)
      if (rt.repo) await started.start()
    })().catch(() => undefined)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    monitor?.stop()
    return next(e)
  })

  on('command.run', { command: 'gitflow' }, async $ => {
    if (!actions || !runtime?.repo) return { text: 'GitFlow: no Git repository in this folder.' }
    if (await getIsPaneOpen($)) {
      await actions.closePane()
      return { text: 'GitFlow: compact mode.' }
    }
    // $.ui.open con el $ del comando: el motor la atribuye al usuario y la coloca a cualquier ancho.
    const isOpen = await actions.afterOpen(await $.ui.open({ id: PANE_ID, title: 'GitFlow', focus: true }))
    return { text: isOpen ? 'GitFlow: panel opened.' : 'GitFlow: the panel could not be placed.' }
  })

  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if (MUTATING_TOOLS.has(String(e.tool))) monitor?.scheduleRefresh()
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: 'gitflow' }, async ($, e) => {
    const ui = $.ui.resolve(e) as Ui
    if (!actions) {
      const { Text } = ui
      return <Text color={palette.muted}>GitFlow is starting…</Text>
    }
    return renderPane($, ui, e.props.bodyColumns, palette, actions)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!actions || e.props.hasSurvey || (await getIsPaneOpen($))) return next(e)
    const tree = await renderBand($, $.ui.resolve(e) as Ui, e.props.bodyColumns, palette, actions)
    return tree ?? next(e)
  })

  // Tooltip: recuerda qué elemento del panel tiene el foco.
  on('ui.focus', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId === PANE_ID) await setFocusHint($, () => e.element ?? null)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE_ID) await actions?.markClosed()
    return result
  }).catch(($, e, next) => next(e))
}
