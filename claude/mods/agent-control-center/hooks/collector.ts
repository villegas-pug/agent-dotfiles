// Recolección: agentes vivos, registro, inferencia, solicitudes, planes, resultados y actividad.
// Produce una Snapshot inmutable. Las cachés son datos planos que guarda el monitor (se reinician al recargar).
import type { EngineInterface } from 'claude-code'
import type { AgentView, Envelope, Snapshot } from '../types'
import { statusChanges } from './domain/activity'
import { buildViews, countAgents } from './domain/registry'
import { buildResults } from './domain/results'
import { parseAgents } from './herdr/parse'
import { herdrCall } from './herdr/run'
import type { Runtime } from './runtime'
import { readActivity, recordActivity } from './sources/activity'
import { collectRequests, type InboxCache } from './sources/inbox'
import { listPlans, scanPlans, type PlanScanCache } from './sources/plans'
import { inferCached, peekInferred, retainInferred, type InferenceCache } from './sources/inference'
import { collectPlaces, newPlacesCache, type PlacesCache } from './sources/places'
import { loadRuns } from './sources/runs'
import { claimStatusMemo, loadOrchestrator } from './sources/store'
import { hashText } from './util'

export const ACTIVITY_LIMIT = 300

/** Cachés entre recolecciones (no se releen pantallas ni transcripciones sin cambios). */
export type CollectorCache = { inference: InferenceCache; requests: InboxCache; planScans: PlanScanCache; places: PlacesCache }

export function newCollectorCache(): CollectorCache {
  return { inference: new Map(), requests: new Map(), planScans: new Map(), places: newPlacesCache() }
}

/** Vista sin los campos volátiles (spinner del título, foco) para calcular el hash. */
function stableView(view: AgentView) {
  const title = view.live.title?.replace(/^[^\p{L}\p{N}]+/u, '') ?? null
  return { ...view, live: { ...view.live, title, isFocused: false } }
}

export async function collectSnapshot($: EngineInterface, rt: Runtime, cache: CollectorCache): Promise<Snapshot> {
  const now = await $.clock.now()
  const listed = await herdrCall($, ['agent', 'list'])
  const live = listed.isOk ? parseAgents(listed.value['agents']) : []
  const error = listed.isOk ? null : listed.message
  const runs = await loadRuns($, rt)
  const orchestrator = await loadOrchestrator($)

  // Inferencia solo para agentes no registrados (se calcula antes de construir la vista).
  for (const view of buildViews(live, runs, orchestrator, () => null, rt.hostPane)) {
    if (view.origin === 'det') await inferCached($, rt, cache.inference, view.live)
  }
  retainInferred(cache.inference, new Set(live.map(agent => agent.terminalId || agent.paneId)))
  const agents = buildViews(live, runs, orchestrator, agent => peekInferred(cache.inference, agent), rt.hostPane)

  // Actividad por diferencias: una sola sesión gana la escritura de la memoria y registra.
  if (listed.isOk) {
    const names = new Map(agents.map(view => [view.live.terminalId || view.live.paneId, view.name]))
    const changes: Envelope[] = []
    let isWinner = false
    try {
      isWinner = await claimStatusMemo($, previous => {
        const diff = statusChanges(previous, live, names, now)
        changes.splice(0, changes.length, ...diff.entries)
        return diff.memo
      })
    } catch {
      isWinner = false
    }
    if (isWinner && changes.length > 0) {
      try {
        await recordActivity($, rt.root, changes)
      } catch {
        // La auditoría no debe tumbar el sondeo.
      }
    }
  }

  const snapshot: Snapshot = {
    agents,
    requests: [],
    plans: [],
    results: buildResults(runs),
    activity: await readActivity($, rt.root, ACTIVITY_LIMIT),
    counters: { ...countAgents(agents), inbox: 0, plans: 0 },
    orchestrator,
    hostPane: rt.hostPane,
    places: listed.isOk ? await collectPlaces($, cache.places, live, now) : cache.places.places,
    error,
    at: now,
    hash: '',
  }
  snapshot.requests = await collectRequests($, cache.requests, agents, now)
  snapshot.counters.inbox = snapshot.requests.length
  try {
    await scanPlans($, rt, cache.planScans, agents)
  } catch {
    // Un plan ilegible no debe tumbar el sondeo.
  }
  snapshot.plans = await listPlans($, rt.root)
  snapshot.counters.plans = snapshot.plans.filter(plan => plan.status === 'pending').length
  // El hash excluye la hora: solo cambia si cambia algo visible.
  // También ignora el glifo animado del título y el foco: cambian sin aportar nada a la banda y
  // provocarían un redibujado en cada sondeo de cada sesión abierta.
  snapshot.hash = hashText(JSON.stringify({ ...snapshot, agents: snapshot.agents.map(stableView), at: 0, hash: '' }))
  return snapshot
}
