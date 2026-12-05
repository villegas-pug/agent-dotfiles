// Monitoreo: polling barato de `git status`, fetch periódico con backoff y escritura de estado
// solo cuando el hash cambia (sin redibujados ni parpadeos innecesarios).
import type { EngineInterface, Timer } from 'claude-code'
import type { RepoSnapshot, SyncStatus } from '../types'
import { fetchRemote } from './git/operations'
import { detectHooks, readSnapshot } from './git/snapshot'
import type { Runtime } from './runtime'
import { getIsPaneOpen, getNow, getSync, setNow, setSnapshot, setSync } from './state'

const STATUS_INTERVAL = 3_000
const MAX_BACKOFF = 15 * 60_000
const NOW_GRANULARITY = 5_000

export type Monitor = {
  start: () => Promise<void>
  stop: () => void
  refresh: () => Promise<void>
  scheduleRefresh: (delayMs?: number) => void
  fetchNow: () => Promise<void>
}

/** Backoff exponencial ante fallos de red, con tope. */
export function nextFetchDelay(intervalMs: number, failures: number): number {
  return failures === 0 ? intervalMs : Math.min(MAX_BACKOFF, intervalMs * 2 ** Math.min(failures, 8))
}

export function createMonitor($: EngineInterface, rt: Runtime, onChange: (snapshot: RepoSnapshot, previous: RepoSnapshot | null) => void): Monitor {
  let lastHash = ''
  let previous: RepoSnapshot | null = null
  let isRefreshing = false
  let isRefreshQueued = false
  let isFetching = false
  let ticker: Timer | null = null
  let debounce: Timer | null = null

  async function refresh(): Promise<void> {
    if (!rt.repo) return
    // Single-flight: si llega otra petición durante la lectura, se repite una sola vez.
    if (isRefreshing) {
      isRefreshQueued = true
      return
    }
    isRefreshing = true
    try {
      do {
        isRefreshQueued = false
        const snapshot = await readSnapshot($, rt.repo)
        const hash = snapshot?.hash ?? 'none'
        if (hash !== lastHash) {
          lastHash = hash
          await setSnapshot($, () => snapshot)
          if (snapshot) onChange(snapshot, previous)
          previous = snapshot
        }
      } while (isRefreshQueued)
    } finally {
      isRefreshing = false
    }
  }

  function scheduleRefresh(delayMs = 300): void {
    debounce?.cancel()
    debounce = $.clock.after(delayMs, () => void refresh())
  }

  async function fetchNow(): Promise<void> {
    const repo = rt.repo
    if (!repo || isFetching || repo.remotes.length === 0) return
    isFetching = true
    try {
      await setSync($, (sync): SyncStatus => ({ ...sync, phase: 'fetching' }))
      const result = await fetchRemote($, repo)
      const now = await $.clock.now()
      await setSync($, (sync): SyncStatus => {
        if (result.isOk) {
          return { phase: 'idle', lastFetchAt: now, nextFetchAt: now + rt.options.fetchIntervalMs, failures: 0, message: null }
        }
        const failures = sync.failures + 1
        const phase = result.kind === 'auth' ? 'auth' : result.kind === 'offline' || result.kind === 'timeout' ? 'offline' : 'error'
        return { ...sync, phase, failures, nextFetchAt: now + nextFetchDelay(rt.options.fetchIntervalMs, failures), message: result.message }
      })
      // Los hooks del repo pueden cambiar (p. ej. tras instalar husky): se revisan con cada fetch.
      repo.hookSource = await detectHooks($, repo.root, repo.gitDir)
    } finally {
      isFetching = false
    }
    await refresh()
  }

  async function tick(): Promise<void> {
    await refresh()
    const now = await $.clock.now()
    const sync = await getSync($)
    if (now >= sync.nextFetchAt) await fetchNow()
    // El reloj de «fetch: 12s ago» solo avanza mientras el panel está abierto.
    if (await getIsPaneOpen($)) {
      const rounded = Math.floor(now / NOW_GRANULARITY) * NOW_GRANULARITY
      if ((await getNow($)) !== rounded) await setNow($, () => rounded)
    }
  }

  return {
    async start() {
      ticker?.cancel()
      await setSync($, (sync): SyncStatus => ({ ...sync, phase: sync.phase === 'fetching' ? 'idle' : sync.phase, nextFetchAt: 0 }))
      await refresh()
      ticker = $.clock.every(STATUS_INTERVAL, () => void tick().catch(() => undefined))
    },
    stop() {
      ticker?.cancel()
      debounce?.cancel()
      ticker = null
    },
    refresh,
    scheduleRefresh,
    fetchNow,
  }
}
