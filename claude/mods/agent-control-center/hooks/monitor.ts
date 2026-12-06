// Monitoreo: sondeo single-flight de Herdr y escritura de estado solo cuando el hash cambia.
// Con el panel abierto se sondea cada `refreshMs`; cerrado, solo para la banda y con menos frecuencia.
import type { EngineInterface, Timer } from 'claude-code'
import { collectSnapshot, newCollectorCache } from './collector'
import type { Runtime } from './runtime'
import { getIsPaneOpen, getNow, setNow, setSnapshot } from './state'

export const BAND_INTERVAL = 15_000
const NOW_GRANULARITY = 5_000

export type Monitor = {
  start: () => Promise<void>
  stop: () => void
  refresh: () => Promise<void>
  scheduleRefresh: (delayMs?: number) => void
}

export function createMonitor($: EngineInterface, rt: Runtime): Monitor {
  const cache = newCollectorCache()
  let lastHash = ''
  let lastRun = 0
  let isRefreshing = false
  let isRefreshQueued = false
  let ticker: Timer | null = null
  let debounce: Timer | null = null

  async function refresh(): Promise<void> {
    // Single-flight: si llega otra petición durante la lectura, se repite una sola vez.
    if (isRefreshing) {
      isRefreshQueued = true
      return
    }
    isRefreshing = true
    try {
      do {
        isRefreshQueued = false
        const snapshot = await collectSnapshot($, rt, cache)
        lastRun = await $.clock.now()
        if (snapshot.hash !== lastHash) {
          lastHash = snapshot.hash
          await setSnapshot($, () => snapshot)
        }
      } while (isRefreshQueued)
    } finally {
      isRefreshing = false
    }
  }

  function scheduleRefresh(delayMs = 300): void {
    debounce?.cancel()
    debounce = $.clock.after(delayMs, () => void refresh().catch(() => undefined))
  }

  async function tick(): Promise<void> {
    const now = await $.clock.now()
    const isOpen = await getIsPaneOpen($)
    const interval = isOpen ? rt.options.refreshMs : BAND_INTERVAL
    if (now - lastRun >= interval - 50) await refresh()
    // El reloj de las edades («12s») solo avanza con el panel abierto.
    if (isOpen) {
      const rounded = Math.floor(now / NOW_GRANULARITY) * NOW_GRANULARITY
      if ((await getNow($)) !== rounded) await setNow($, () => rounded)
    }
  }

  return {
    async start() {
      ticker?.cancel()
      await refresh().catch(() => undefined)
      // Un único temporizador al ritmo más rápido; tick decide si toca sondear.
      ticker = $.clock.every(Math.min(rt.options.refreshMs, BAND_INTERVAL), () => void tick().catch(() => undefined))
    },
    stop() {
      ticker?.cancel()
      debounce?.cancel()
      ticker = null
    },
    refresh,
    scheduleRefresh,
  }
}
