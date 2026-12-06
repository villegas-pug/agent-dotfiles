// Capacidades descubiertas de un arnés y reglas comunes de selección de modelo (puro).
// Los campos con `_` son internos: se guardan en caché y no se muestran.
import type { AgentSpec, Launch } from '../orchestration/model'
import { SpecError, validIdentifier } from '../orchestration/spec'

export const HARNESSES = ['claude', 'codex', 'opencode', 'kimi'] as const
export type Harness = (typeof HARNESSES)[number]

export type Model = { id: string; label: string; provider: string | null; efforts: string[]; access: string | null }
export type NativeAgent = { id: string; label: string }

export type Report = {
  kind: string
  /** authenticated | unauthenticated | unknown | not_installed | not_required */
  auth: string
  version: string | null
  models: Model[]
  providers: { id: string; label: string; auth: string }[]
  agents: NativeAgent[]
  permissions: string[]
  strictReadOnly: boolean
  nativePicker: string | null
  notes: string[]
  defaultModel: string | null
  /** `free`: texto validado (alias o nombre completo); `catalog`: lista consultada. */
  modelInput: 'catalog' | 'free'
  modelHints: string[]
  /** Esfuerzos globales cuando no dependen del modelo (Claude `--effort`). */
  efforts: string[]
  _help: string
  _rules: Record<string, unknown[]>
  _connected: string[]
  _freeModels: string[]
}

export function emptyReport(kind: string): Report {
  return {
    kind, auth: 'not_installed', version: null, models: [], providers: [], agents: [], permissions: [], strictReadOnly: false,
    nativePicker: null, notes: [], defaultModel: null, modelInput: 'catalog', modelHints: [], efforts: [],
    _help: '', _rules: {}, _connected: [], _freeModels: [],
  }
}

export function model(id: string, label: string, provider: string | null, efforts: string[], access: string | null): Model {
  return { id, label, provider, efforts, access }
}

export function emptyLaunch(): Launch {
  return { args: [], checkpoints: [] }
}

/** Esfuerzos aplicables al modelo elegido. */
export function effortsFor(report: Report, modelId: string): string[] {
  if (report.modelInput === 'free') return report.efforts
  return report.models.find(m => m.id === modelId)?.efforts ?? []
}

/** Primera versión semántica de un banner (`codex-cli 0.173.0`, `opencode v2.4.5`). */
export function firstSemver(text: string): string | null {
  const match = /(?:^|[^\d.])(\d+\.\d+\.\d[0-9A-Za-z.+-]*)/.exec(text)
  return match?.[1]?.replace(/[.+-]+$/, '') ?? null
}

/** Selección y validación de modelo y esfuerzo común a todos los arneses. */
export function selectModel(kind: string, spec: AgentSpec, report: Report): Model | null {
  if (spec.model === 'native') {
    if (!report.nativePicker || spec.effort) throw new SpecError(`${kind}: completa modelo y esfuerzo en el selector nativo.`)
    return null
  }
  let selected: Model | null
  if (report.modelInput === 'free' && spec.model) {
    if (!validIdentifier(spec.model, 120)) throw new SpecError(`${kind}: el nombre de modelo contiene caracteres no admitidos.`)
    selected = model(spec.model, spec.model, null, report.efforts, null)
  } else {
    selected = report.models.find(m => m.id === spec.model) ?? null
    if (spec.model && !selected) throw new SpecError(`${kind}: el modelo solicitado no figura en el catálogo efectivo.`)
  }
  if (spec.effort) {
    const allowed = selected ? selected.efforts.includes(spec.effort) : report.modelInput === 'free' && report.efforts.includes(spec.effort)
    if (!allowed) throw new SpecError(`${kind}: el esfuerzo solicitado no figura para ese modelo.`)
  }
  return selected
}
