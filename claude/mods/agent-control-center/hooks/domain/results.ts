// Agentes de las ejecuciones (pestaña Results, puro). Las de la skill son de solo lectura.
import type { ResultItem } from '../../types'
import type { LoadedRun } from '../orchestration/model'
import { baseName } from '../util'

export const RESULT_LIMIT = 60

export function resultKey(item: Pick<ResultItem, 'dir' | 'agent'>): string {
  return `${item.dir}|${item.agent}`
}

export function buildResults(runs: readonly LoadedRun[]): ResultItem[] {
  const items: ResultItem[] = []
  for (const { dir, state, isLegacy } of runs) {
    for (const spec of state.plan.agents) {
      const record = state.agents[spec.name]
      if (!record) continue
      items.push({
        dir,
        run: baseName(dir),
        agent: spec.name,
        harness: spec.harness,
        mode: spec.mode,
        status: record.status,
        stage: record.stage,
        paneId: record.pane_id,
        summary: record.summary ?? null,
        evidence: record.evidence ?? null,
        note: record.note ?? null,
        warning: record.dispatch_warning ?? record.launch_warning ?? null,
        isPaused: state.paused,
        hasTurn: Boolean(record.turn),
        checkpoints: record.checkpoints ?? [],
        isVerified: Boolean(record.verified_by_user),
        isOperable: !isLegacy && state.owner === 'plugin',
      })
    }
    if (items.length >= RESULT_LIMIT) break
  }
  return items.slice(0, RESULT_LIMIT)
}
