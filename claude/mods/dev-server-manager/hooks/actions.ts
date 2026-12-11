// Intenciones del usuario (clics): detectar y confirmar servicios, iniciar, detener, reiniciar, logs y edición.
// Ninguna operación lanza un comando que el usuario no haya confirmado en la revisión, y ninguna detiene
// un proceso sin verificar antes que sigue siendo el que lanzó el mod.
import type { EngineInterface, Timer, UiOpenResult } from 'claude-code'
import type { Candidate, ProjectConfig, ProjectView, ServiceView, Tone } from '../types'
import { proposeWithHaiku } from './detect/ai'
import { fingerprintOf } from './detect/fingerprint'
import { scanProject, toConfig, type FsPort } from './detect/scan'
import type { Monitor } from './monitor'
import { killProcess, launchProcess, openUrl, probeProcesses } from './proc/platform'
import type { ProbeTarget } from './proc/types'
import { logPathFor, PANE_ID, type Runtime } from './runtime'
import {
  getConflict, getDraft, getIsPaneOpen, getServices, setBusy, setConflict, setDraft, setIsPaneOpen, setLogs, setNotice, setProject, setView,
} from './state'
import { loadConfig, projectKey, saveConfig, saveRecords } from './store'
import { joinPath, normalizeName } from './util'

export type Outcome = 'started' | 'already' | 'conflict' | 'error'

const NOTICE_MS = 10_000

/** Vista del proyecto para el panel a partir del runtime. */
export function projectView(rt: Runtime, staleReason: string | null, detected = 0): ProjectView {
  return { root: rt.root, name: rt.name, services: rt.services, isConfirmed: rt.services.length > 0, staleReason, detected }
}

export function createActions($: EngineInterface, rt: Runtime, monitor: Monitor) {
  let noticeTimer: Timer | null = null
  let staleReason: string | null = null
  // Servicios propuestos por la detección silenciosa del arranque (la banda los anuncia).
  let detected = 0
  // Servicios con una operación en curso: un segundo clic (o Start All) no puede lanzar dos instancias.
  const inFlight = new Set<string>()

  const serviceOf = (id: string) => rt.services.find(service => service.id === id)
  const targetOf = (id: string): ProbeTarget | null => {
    const record = rt.records[id]
    return record ? { id, pid: record.pid, create: record.create, marker: record.marker } : null
  }

  async function exclusive<T>(id: string, fallback: T, work: () => Promise<T>): Promise<T> {
    if (inFlight.has(id)) {
      say('info', `${serviceOf(id)?.name ?? id} is busy with another operation.`)
      return fallback
    }
    inFlight.add(id)
    try {
      return await work()
    } finally {
      inFlight.delete(id)
    }
  }

  function say(tone: Tone, text: string): void {
    noticeTimer?.cancel()
    void setNotice($, () => ({ tone, text }))
    noticeTimer = $.clock.after(NOTICE_MS, () => void setNotice($, () => null))
  }

  async function publishProject(): Promise<void> {
    await setProject($, () => projectView(rt, staleReason, detected))
  }

  async function persistServices(): Promise<void> {
    const stored = await loadConfig($, rt.root)
    const config: ProjectConfig = { root: rt.root, watched: stored?.watched ?? {}, confirmedAt: stored?.confirmedAt ?? (await $.clock.now()), services: rt.services }
    await saveConfig($, config)
    await publishProject()
  }

  // ── Panel ────────────────────────────────────────────────────────────────────────────────────

  /**
   * Registra el resultado de abrir el panel. La llamada a $.ui.open la hace el handler del clic o del
   * comando con su propio $, para que el motor la atribuya al usuario y la coloque a cualquier ancho.
   */
  async function afterOpen(placed: UiOpenResult): Promise<boolean> {
    if (!placed.isPlaced) {
      $.ui.toast(`Dev Servers: the panel can't be placed here (${placed.reason})`)
      return false
    }
    await setIsPaneOpen($, () => true)
    await setView($, () => ({ name: 'services' }))
    await publishProject()
    await monitor.refresh()
    // Primera vez en este proyecto: la detección es determinista y barata, así que se ofrece sola.
    if (rt.services.length === 0) void detect().catch(() => undefined)
    return true
  }

  async function closePane(): Promise<void> {
    await markClosed()
    await $.ui.close({ id: PANE_ID })
  }

  async function markClosed(): Promise<void> {
    await setIsPaneOpen($, () => false)
    await setLogs($, () => null)
    await setConflict($, () => null)
  }

  async function backToServices(): Promise<void> {
    await setLogs($, () => null)
    await setView($, () => ({ name: 'services' }))
  }

  // ── Detección y revisión ─────────────────────────────────────────────────────────────────────

  async function detect(): Promise<void> {
    await setBusy($, () => 'Detecting services…')
    try {
      const fs: FsPort = { list: dir => $.fs.list(dir), read: path => $.fs.read(path) }
      const scan = await scanProject(fs, rt.root, rt.platform.isWindows)
      // Una re-detección conserva lo que el usuario ya editó del mismo servicio.
      const candidates: Candidate[] = scan.candidates.map(candidate => {
        const existing = serviceOf(candidate.id)
        return existing ? { ...candidate, command: existing.command, port: existing.port, name: existing.name } : candidate
      })
      if (candidates.length === 0 && scan.unresolved.length === 0) {
        say('warning', 'No development servers were detected in this folder.')
        return
      }
      await setDraft($, () => ({ candidates, unresolved: scan.unresolved }))
      await setView($, () => ({ name: 'review' }))
    } finally {
      await setBusy($, () => null)
    }
  }

  async function toggleCandidate(id: string): Promise<void> {
    await setDraft($, draft => draft && { ...draft, candidates: draft.candidates.map(item => (item.id === id ? { ...item, isIncluded: !item.isIncluded } : item)) })
  }

  async function setCandidateCommand(id: string, command: string): Promise<void> {
    const value = command.trim()
    if (!value || /[\r\n]/.test(value)) {
      say('error', 'The command must be a single non-empty line.')
      return
    }
    await setDraft($, draft => draft && { ...draft, candidates: draft.candidates.map(item => (item.id === id ? { ...item, command: value } : item)) })
  }

  async function cancelReview(): Promise<void> {
    await setDraft($, () => null)
    await setView($, () => ({ name: 'services' }))
  }

  async function confirmDraft(): Promise<void> {
    const draft = await getDraft($)
    if (!draft) return
    const included = draft.candidates.filter(candidate => candidate.isIncluded)
    if (included.length === 0) {
      say('warning', 'Select at least one service to continue.')
      return
    }
    await setBusy($, () => 'Saving services…')
    try {
      const watched: Record<string, string> = {}
      for (const candidate of included) {
        try {
          watched[candidate.source] = fingerprintOf(candidate.source, await $.fs.read(joinPath(rt.root, candidate.source)))
        } catch {
          // Servicio añadido sin manifiesto legible: no se vigila.
        }
      }
      const services = included.map(toConfig)
      // Un servicio que sale de la configuración no puede quedar corriendo sin controles.
      for (const id of Object.keys(rt.records)) {
        if (services.some(service => service.id === id)) continue
        if (!(await stopOne(id))) {
          say('error', `${id} could not be stopped, so the configuration was not changed. Stop it first.`)
          return
        }
      }
      await saveConfig($, { root: rt.root, services, watched, confirmedAt: await $.clock.now() })
      rt.services = services
      staleReason = null
      await publishProject()
      await setDraft($, () => null)
      await setView($, () => ({ name: 'services' }))
      await monitor.refresh()
      say('success', `Saved ${services.length} service${services.length === 1 ? '' : 's'}. Nothing runs until you press Start.`)
    } finally {
      await setBusy($, () => null)
    }
  }

  async function askHaiku(): Promise<void> {
    const draft = await getDraft($)
    if (!draft || draft.unresolved.length === 0) return
    if (!rt.options.isAiEnabled) {
      say('warning', 'Haiku detection is switched off (setting "ai").')
      return
    }
    await setBusy($, () => 'Asking Haiku…')
    try {
      const outcome = await proposeWithHaiku($, rt.root, draft.unresolved)
      if (!outcome.isOk) {
        say('warning', outcome.reason)
        return
      }
      const found = outcome.candidates
      await setDraft($, current => current && {
        candidates: [...current.candidates, ...found.filter(item => !current.candidates.some(known => known.id === item.id))],
        unresolved: current.unresolved.filter(item => !found.some(candidate => candidate.cwd === item.dir)),
      })
      say('info', 'Haiku proposed commands. Review them before confirming: nothing has run.')
    } finally {
      await setBusy($, () => null)
    }
  }

  // ── Procesos ─────────────────────────────────────────────────────────────────────────────────

  /** Detiene el árbol de un servicio tras verificar su identidad. true: ya no queda proceso nuestro. */
  async function stopOne(id: string): Promise<boolean> {
    const record = rt.records[id]
    const target = targetOf(id)
    if (!record || !target) return true
    record.stopRequestedAt = await $.clock.now()
    await saveRecords($, rt.root, rt.records)
    await monitor.refresh()
    let result: Awaited<ReturnType<typeof killProcess>>
    try {
      result = await killProcess($, rt.platform, target)
    } catch (error) {
      // El SO no respondió: el servicio no puede quedar en «Stopping» para siempre.
      result = { isOk: false, reason: 'failed', message: `Could not stop it: ${error instanceof Error ? error.message : String(error)}` }
    }
    if (result.isOk) {
      delete rt.records[id]
      rt.errorNotes.delete(id)
    } else if (result.reason === 'foreign') {
      // El PID ya es de otro proceso: el registro caducó y no se toca nada.
      delete rt.records[id]
      say('warning', result.message)
    } else {
      delete record.stopRequestedAt
      say('error', result.message)
    }
    await saveRecords($, rt.root, rt.records)
    await monitor.refresh()
    return result.isOk || result.reason === 'foreign'
  }

  function stopService(id: string): Promise<void> {
    return exclusive(id, undefined, async () => {
      const name = serviceOf(id)?.name ?? id
      await setBusy($, () => `Stopping ${name}…`)
      try {
        if (await stopOne(id)) say('info', `${name} stopped.`)
      } finally {
        await setBusy($, () => null)
      }
    })
  }

  /** Avisa (sin bloquear) cuando el proyecto Node no tiene dependencias instaladas; nunca las instala. */
  async function warnMissingDependencies(id: string): Promise<void> {
    const service = serviceOf(id)
    if (!service || !/^(npm|pnpm|yarn|bun)\b/.test(service.command)) return
    const cwd = joinPath(rt.root, service.cwd)
    const hasModules = (await $.fs.exists(joinPath(cwd, 'node_modules')).catch(() => true)) || (await $.fs.exists(joinPath(rt.root, 'node_modules')).catch(() => true))
    if (!hasModules) say('warning', `${service.name}: node_modules not found. Dependencies are never installed automatically; run the install yourself.`)
  }

  function startService(id: string, force = false): Promise<Outcome> {
    return exclusive<Outcome>(id, 'already', () => startInner(id, force))
  }

  async function startInner(id: string, force: boolean): Promise<Outcome> {
    const service = serviceOf(id)
    if (!service) return 'error'
    await monitor.refresh()
    const current: ServiceView | undefined = (await getServices($)).find(view => view.id === id)
    if (current && (current.status === 'running' || current.status === 'starting' || current.status === 'stopping')) {
      say('info', `${service.name} is already ${current.status}.`)
      return 'already'
    }
    // Un registro que sobrevive en estado Error puede seguir vivo: se detiene antes de lanzar otra instancia.
    if (rt.records[id] && !(await stopOne(id))) return 'error'

    if (!force && typeof service.port === 'number') {
      const others = Object.keys(rt.records).map(targetOf).filter((target): target is ProbeTarget => target !== null)
      const { owners, items } = await probeProcesses($, rt.platform, others, [service.port])
      const owner = owners[0]
      if (owner) {
        const managed = rt.services.find(candidate => items.some(item => item.id === candidate.id && item.ports.includes(owner.port)))
        await setConflict($, () => ({ id, port: owner.port, pid: owner.pid, name: managed ? `${managed.name} (managed)` : owner.name, isManaged: Boolean(managed) }))
        say('warning', `Port ${owner.port} is in use by ${owner.name} (PID ${owner.pid}). Nothing was changed.`)
        return 'conflict'
      }
    }
    await setConflict($, () => null)
    await setBusy($, () => `Starting ${service.name}…`)
    try {
      void warnMissingDependencies(id).catch(() => undefined)
      const logPath = logPathFor(rt, id)
      // Crea la carpeta de logs (cmd no la crea al redirigir) y deja el log vacío para este arranque.
      await $.fs.write(logPath, '').catch(() => undefined)
      const result = await launchProcess($, rt.platform, { key: `${projectKey(rt.root)}:${id}`, cwd: joinPath(rt.root, service.cwd), command: service.command, logPath })
      if (!result.isOk) {
        say('error', result.message)
        return 'error'
      }
      rt.errorNotes.delete(id)
      rt.records[id] = { pid: result.pid, create: result.create, marker: result.marker, logPath, launchedAt: await $.clock.now() }
      await saveRecords($, rt.root, rt.records)
      await monitor.refresh()
      return 'started'
    } finally {
      await setBusy($, () => null)
    }
  }

  function restartService(id: string): Promise<void> {
    return exclusive(id, undefined, async () => {
      const name = serviceOf(id)?.name ?? id
      await setBusy($, () => `Restarting ${name}…`)
      try {
        if (!(await stopOne(id))) return
      } finally {
        await setBusy($, () => null)
      }
      await startInner(id, false)
    })
  }

  async function startAll(): Promise<void> {
    // Primero los backends: los frontends suelen necesitar su API al arrancar.
    const ordered = [...rt.services].sort((a, b) => Number(b.role === 'backend') - Number(a.role === 'backend'))
    const outcomes: Outcome[] = []
    for (const service of ordered) outcomes.push(await startService(service.id))
    const started = outcomes.filter(outcome => outcome === 'started').length
    const blocked = outcomes.filter(outcome => outcome === 'conflict').length
    const failed = outcomes.filter(outcome => outcome === 'error').length
    if (blocked + failed === 0) say('success', started > 0 ? `Started ${started} service${started === 1 ? '' : 's'}.` : 'Everything is already running.')
    else say('warning', `Started ${started}; ${blocked} blocked by a port conflict, ${failed} failed.`)
  }

  async function stopAll(): Promise<void> {
    await setBusy($, () => 'Stopping all services…')
    try {
      const ids = Object.keys(rt.records)
      const results = await Promise.all(ids.map(id => exclusive(id, true, () => stopOne(id))))
      if (results.every(Boolean)) say('info', ids.length > 0 ? 'All services stopped.' : 'No managed services are running.')
    } finally {
      await setBusy($, () => null)
    }
  }

  /** Para `onExit: stop`: sin mensajes ni estado, con el menor trabajo posible. */
  async function stopAllQuietly(): Promise<void> {
    await Promise.all(Object.keys(rt.records).map(id => stopOne(id).catch(() => false)))
  }

  async function startAnyway(): Promise<void> {
    const conflict = await getConflict($)
    if (conflict) await startService(conflict.id, true)
  }

  async function dismissConflict(): Promise<void> {
    await setConflict($, () => null)
  }

  async function openService(id: string): Promise<void> {
    const url = (await getServices($)).find(view => view.id === id)?.url
    if (!url) return
    try {
      await openUrl($, rt.platform, url)
    } catch {
      say('error', `Could not open ${url}.`)
    }
  }

  // ── Logs ─────────────────────────────────────────────────────────────────────────────────────

  async function showLogs(id: string): Promise<void> {
    await setLogs($, () => ({ id, lines: [], isPaused: false, onlyIssues: false, note: 'Loading…' }))
    await setView($, () => ({ name: 'logs', id }))
    await monitor.refreshLogs(true)
  }

  async function togglePause(): Promise<void> {
    await setLogs($, logs => logs && { ...logs, isPaused: !logs.isPaused })
    await monitor.refreshLogs(true)
  }

  async function toggleIssues(): Promise<void> {
    await setLogs($, logs => logs && { ...logs, onlyIssues: !logs.onlyIssues })
  }

  // ── Edición ──────────────────────────────────────────────────────────────────────────────────

  async function showEdit(id: string): Promise<void> {
    await setView($, () => ({ name: 'edit', id }))
  }

  async function saveName(id: string, raw: string): Promise<void> {
    const parsed = normalizeName(raw)
    if (!parsed.isOk) {
      say('error', parsed.message)
      return
    }
    rt.services = rt.services.map(service => (service.id === id ? { ...service, name: parsed.value } : service))
    await persistServices()
    say('success', 'Name saved.')
  }

  async function saveCommand(id: string, command: string): Promise<void> {
    const value = command.trim()
    if (!value || /[\r\n]/.test(value)) {
      say('error', 'The command must be a single non-empty line.')
      return
    }
    rt.services = rt.services.map(service => (service.id === id ? { ...service, command: value } : service))
    await persistServices()
    say('success', 'Command saved.')
  }

  /** Vacío: se descubre del proceso; `0` o `none`: el servicio no escucha puertos; 1–65535: puerto esperado. */
  async function savePort(id: string, raw: string): Promise<void> {
    const text = raw.trim().toLowerCase()
    let port: number | null | undefined
    if (text === '') port = undefined
    else if (text === '0' || text === 'none') port = null
    else if (/^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535) port = Number(text)
    else {
      say('error', 'Port must be 1-65535, empty (auto) or 0 (no port).')
      return
    }
    rt.services = rt.services.map(service => {
      if (service.id !== id) return service
      const { port: _previous, ...rest } = service
      return port === undefined ? rest : { ...rest, port }
    })
    await persistServices()
    say('success', 'Port saved.')
  }

  async function setDetected(count: number): Promise<void> {
    detected = count
    await publishProject()
  }

  async function setStale(reason: string | null): Promise<void> {
    staleReason = reason
    await publishProject()
  }

  return {
    isAiEnabled: rt.options.isAiEnabled,
    afterOpen,
    closePane,
    markClosed,
    backToServices,
    detect,
    toggleCandidate,
    setCandidateCommand,
    cancelReview,
    confirmDraft,
    askHaiku,
    startService,
    stopService,
    restartService,
    startAll,
    stopAll,
    stopAllQuietly,
    startAnyway,
    dismissConflict,
    openService,
    showLogs,
    togglePause,
    toggleIssues,
    showEdit,
    saveName,
    saveCommand,
    savePort,
    setStale,
    setDetected,
    isPaneOpen: () => getIsPaneOpen($),
  }
}

export type Actions = ReturnType<typeof createActions>
