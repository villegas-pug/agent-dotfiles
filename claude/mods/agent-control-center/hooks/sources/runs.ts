// Ejecuciones en disco: las del mod (<raíz>/runs/run-*) y, solo lectura, las de la skill Python
// (%TEMP%/herdr-orchestrator-*). Los registros ilegibles o de otra versión se ignoran.
import type { EngineInterface } from 'claude-code'
import type { LoadedRun, RunState } from '../orchestration/model'
import type { Runtime } from '../runtime'
import { joinPath } from '../util'
import { listDir, readJson } from './files'

export function runsDir(root: string): string {
  return joinPath(root, 'runs')
}

function isRunState(value: unknown): value is RunState {
  const state = value as RunState | null
  return Boolean(state && state.version === 1 && state.plan && Array.isArray(state.plan.agents) && state.agents)
}

async function loadFrom($: EngineInterface, base: string, prefix: string, isLegacy: boolean): Promise<LoadedRun[]> {
  const entries = (await listDir($, base)).filter(entry => entry.kind === 'dir' && entry.name.startsWith(prefix))
  // Más reciente primero: los nombres llevan marca de tiempo creciente.
  entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
  const runs: LoadedRun[] = []
  for (const entry of entries) {
    const dir = joinPath(base, entry.name)
    const state = await readJson<unknown>($, joinPath(dir, 'state.json'))
    if (isRunState(state)) runs.push({ dir, state, isLegacy })
  }
  return runs
}

/** Ejecuciones del mod y de la skill (más recientes primero, las del mod antes). */
export async function loadRuns($: EngineInterface, rt: Runtime): Promise<LoadedRun[]> {
  const own = await loadFrom($, runsDir(rt.root), 'run-', false)
  const legacy = rt.tempDir ? await loadFrom($, rt.tempDir, 'herdr-orchestrator-', true) : []
  return [...own, ...legacy]
}
