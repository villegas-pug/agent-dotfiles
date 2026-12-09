// Monitoreo: una única consulta al SO por ciclo para todos los procesos lanzados, estado derivado de
// forma pura y escritura de átomos solo cuando algo cambia. Sin registros no consulta nada y nunca usa IA.
import type { EngineInterface, Timer } from 'claude-code'
import type { ServiceView, Status } from '../types'
import { lastIssue, readTail } from './logs'
import { probeProcesses } from './proc/platform'
import { deriveStatus } from './proc/status'
import type { ProbeItem } from './proc/types'
import { logPathFor, type Runtime } from './runtime'
import { getIsPaneOpen, getLogs, getNow, getServices, setLogs, setNow, setServices } from './state'
import { saveRecords } from './store'

const TICK_MS = 2_000
/** Sondeo del SO: ágil mientras hay transiciones o el panel está abierto, espaciado en reposo. */
const ACTIVE_PROBE_MS = 3_000
const IDLE_PROBE_MS = 10_000
const NOW_GRANULARITY = 5_000

export type Monitor = {
  /** Reconoce los procesos que dejó una sesión anterior y arranca el temporizador. */
  start: () => Promise<void>
  stop: () => void
  refresh: () => Promise<void>
  /** `force` relee aunque el log no haya cambiado (al abrir el visor). */
  refreshLogs: (force?: boolean) => Promise<void>
}

const LABEL: Record<Status, string> = { running: 'running', starting: 'starting', stopping: 'stopping', stopped: 'stopped', error: 'failed' }

export function createMonitor($: EngineInterface, rt: Runtime): Monitor {
  let ticker: Timer | null = null
  let lastKey = ''
  let lastLogKey = ''
  let lastProbeAt = 0
  let inFlight: Promise<void> | null = null
  let isRefreshQueued = false
  let previous = new Map<string, Status>()

  const targets = () =>
    Object.entries(rt.records).map(([id, record]) => ({ id, pid: record.pid, create: record.create, marker: record.marker }))

  /** Avisa solo de las transiciones que importan; no repite lo que el panel ya muestra. */
  function notify(views: ServiceView[]): void {
    for (const view of views) {
      const before = previous.get(view.id)
      if (before && before !== view.status && (view.status === 'running' || view.status === 'error')) {
        const name = rt.services.find(service => service.id === view.id)?.name ?? view.id
        $.ui.toast(`Dev Servers: ${name} ${LABEL[view.status]}${view.port ? ` on :${view.port}` : ''}`, { place: 'bar', key: `dsm-${view.id}`, priority: view.status === 'error' ? 'medium' : 'low' })
      }
    }
    previous = new Map(views.map(view => [view.id, view.status]))
  }

  async function refreshOnce(): Promise<void> {
    const now = await $.clock.now()
    const list = targets()
    const probedPid = new Map(list.map(target => [target.id, target.pid]))
    let items = new Map<string, ProbeItem>()
    if (list.length > 0) {
      try {
        items = new Map((await probeProcesses($, rt.platform, list, [])).items.map(item => [item.id, item]))
      } catch {
        // Lectura fallida: se conserva el estado anterior en lugar de inventar uno.
        return
      }
    }
    lastProbeAt = now

    let isDirty = false
    const views: ServiceView[] = []
    for (const service of rt.services) {
      const record = rt.records[service.id]
      // Si el registro cambió durante el sondeo (Restart), el resultado describe el PID viejo y se descarta.
      const current = record && probedPid.get(service.id) === record.pid ? items.get(service.id) : undefined
      let view = deriveStatus({ config: service, record, probe: current, now })
      if (view.status === 'running') rt.errorNotes.delete(service.id)
      if (view.status === 'stopped' && record) {
        // Parada limpia confirmada: el registro ya no describe ningún proceso.
        delete rt.records[service.id]
        isDirty = true
      }
      if (view.status === 'error' && record) {
        let note = rt.errorNotes.get(service.id)
        if (note === undefined) {
          note = lastIssue((await readTail($, logPathFor(rt, service.id)))?.lines ?? []) ?? ''
          rt.errorNotes.set(service.id, note)
        }
        if (note) view = { ...view, message: `${view.message ?? 'Error'}: ${note}` }
      }
      views.push(view)
    }
    if (isDirty) await saveRecords($, rt.root, rt.records)

    const key = JSON.stringify(views)
    if (key !== lastKey) {
      lastKey = key
      notify(views)
      await setServices($, () => views)
    }
  }

  /** Single-flight: si llega otra petición durante la lectura, se repite una sola vez. */
  function refresh(): Promise<void> {
    if (inFlight) {
      // Quien llama espera al ciclo en curso (incluida la repetición encolada) y no lee un estado viejo.
      isRefreshQueued = true
      return inFlight
    }
    inFlight = (async () => {
      try {
        do {
          isRefreshQueued = false
          await refreshOnce()
        } while (isRefreshQueued)
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  async function refreshLogs(force = false): Promise<void> {
    const logs = await getLogs($)
    if (!logs || logs.isPaused) return
    const tail = await readTail($, logPathFor(rt, logs.id))
    const lines = tail?.lines ?? []
    const key = `${logs.id}:${tail?.size ?? -1}:${lines.length}`
    if (!force && key === lastLogKey) return
    lastLogKey = key
    const note = tail ? (lines.length === 0 ? 'The log is empty.' : null) : 'No log yet. Start the service first.'
    await setLogs($, current => (current && current.id === logs.id ? { ...current, lines, note } : current))
  }

  async function tick(): Promise<void> {
    const now = await $.clock.now()
    const isOpen = await getIsPaneOpen($)
    const views = await getServices($)
    const isTransitional = views.some(view => view.status === 'starting' || view.status === 'stopping')
    const interval = isTransitional || isOpen ? ACTIVE_PROBE_MS : IDLE_PROBE_MS
    if (Object.keys(rt.records).length > 0 && now - lastProbeAt >= interval) await refresh()
    if (isOpen) {
      const rounded = Math.floor(now / NOW_GRANULARITY) * NOW_GRANULARITY
      if ((await getNow($)) !== rounded) await setNow($, () => rounded)
      await refreshLogs()
    }
  }

  /** Descarta los registros cuyo proceso ya no es el que lanzamos (reinicio de la máquina, cierre externo). */
  async function adopt(): Promise<void> {
    const list = targets()
    if (list.length === 0) return
    let items: ProbeItem[]
    try {
      items = (await probeProcesses($, rt.platform, list, [])).items
    } catch {
      return
    }
    const live = new Set(items.filter(item => item.isSame).map(item => item.id))
    let isDirty = false
    for (const id of Object.keys(rt.records)) {
      if (!live.has(id)) {
        delete rt.records[id]
        isDirty = true
      }
    }
    if (isDirty) await saveRecords($, rt.root, rt.records)
  }

  return {
    async start() {
      ticker?.cancel()
      await adopt()
      await refresh()
      ticker = $.clock.every(TICK_MS, () => void tick().catch(() => undefined))
    },
    stop() {
      ticker?.cancel()
      ticker = null
    },
    refresh,
    refreshLogs,
  }
}
