// Dev Server Manager: administra los servidores de desarrollo del proyecto desde un panel. Este módulo
// solo cablea eventos con los componentes; la lógica vive en detect/, proc/, monitor.ts, actions.ts y ui/.
// Ninguna operación habitual usa el modelo: detectar, iniciar, detener, estado y logs son código determinista.
import type { Register } from 'claude-code'
import { createActions, projectView, type Actions } from './actions'
import { checkStale, scanProject, type FsPort } from './detect/scan'
import { createMonitor, type Monitor } from './monitor'
import { createPlatform } from './proc/platform'
import { PANE_ID, readOptions, type Runtime } from './runtime'
import { getIsPaneOpen, setProject } from './state'
import { loadConfig, loadRecords } from './store'
import { renderBand } from './ui/band'
import { renderPane } from './ui/pane'
import { paletteFor } from './ui/palette'
import type { Ui } from './ui/sections'
import { baseName } from './util'

export const register: Register = (on, options) => {
  const settings = readOptions(options)
  // 'auto' sigue el tema de Claude Code (se resuelve en session.start); dark mientras tanto.
  let palette = paletteFor(settings.palette === 'light' ? 'light' : 'dark')
  let monitor: Monitor | null = null
  let actions: Actions | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'devservers', description: 'Abre o cierra el panel de Dev Server Manager (servidores de desarrollo)' })
    monitor?.stop()
    monitor = null
    actions = null
    // Sesiones sin interfaz (claude -p, SDK): ni monitoreo ni procesos.
    if (!e.isInteractive) return next(e)

    if (settings.palette === 'auto') {
      try {
        const theme = await $.settings.read({ key: 'theme' })
        palette = paletteFor(typeof theme === 'string' && theme.includes('light') ? 'light' : 'dark')
      } catch {
        // Sin lectura de settings: se mantiene la paleta oscura.
      }
    }

    // La preparación corre en segundo plano: no retrasa el primer prompt.
    void (async () => {
      const machine = await $.session.machine()
      const root = (await $.fs.stat(e.cwd, { resolve: true })).realPath ?? e.cwd
      const dataDir = (await $.process.hookEnv())['CLAUDE_PLUGIN_DATA']
      if (!dataDir) return
      const config = await loadConfig($, root)
      const rt: Runtime = {
        root,
        name: baseName(root),
        options: settings,
        platform: createPlatform(machine.sysname),
        dataDir,
        services: config?.services ?? [],
        records: await loadRecords($, root),
        errorNotes: new Map(),
      }
      const started = createMonitor($, rt)
      const ready = createActions($, rt, started)
      monitor = started
      actions = ready
      await setProject($, () => projectView(rt, null))
      await started.start()
      const fs: FsPort = { list: dir => $.fs.list(dir), read: path => $.fs.read(path) }
      if (config) {
        const reason = await checkStale(fs, config)
        if (reason) await ready.setStale(reason)
      } else {
        // Solo lee manifiestos (sin ejecutar nada ni usar el modelo): la banda anuncia lo detectado.
        const scan = await scanProject(fs, root, rt.platform.isWindows)
        if (scan.candidates.length > 0) await ready.setDetected(scan.candidates.length)
      }
    })().catch(() => undefined)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    monitor?.stop()
    // «unload» es una recarga del mod y «clear» no cierra el proceso: en ambos los servidores deben seguir.
    if (settings.onExit === 'stop' && e.reason !== 'unload' && e.reason !== 'clear') await actions?.stopAllQuietly()
    return next(e)
  })

  on('command.run', { command: 'devservers' }, async $ => {
    if (!actions) return { text: 'Dev Servers: still starting, try again in a moment.' }
    if (await getIsPaneOpen($)) {
      await actions.closePane()
      return { text: 'Dev Servers: compact mode.' }
    }
    // $.ui.open con el $ del comando: el motor la atribuye al usuario y la coloca a cualquier ancho.
    const isOpen = await actions.afterOpen(await $.ui.open({ id: PANE_ID, title: 'Dev Servers', focus: true }))
    return { text: isOpen ? 'Dev Servers: panel opened.' : 'Dev Servers: the panel could not be placed.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => {
    const ui = $.ui.resolve(e) as Ui
    if (!actions) {
      const { Text } = ui
      return <Text color={palette.muted}>Dev Servers is starting…</Text>
    }
    return renderPane($, ui, e.props.bodyColumns, palette, actions, settings.onExit)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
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
