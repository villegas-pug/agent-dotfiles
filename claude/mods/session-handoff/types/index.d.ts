// Contrato de estado de Session Handoff: cada valor que el mod guarda en $.state.

/** Origen de la información de una sección. */
export type Provenance = 'verified' | 'approved' | 'inferred'

export type SectionId =
  | 'objective'
  | 'state'
  | 'requirements'
  | 'approvedDecisions'
  | 'decisions'
  | 'plan'
  | 'files'
  | 'tasks'
  | 'tests'
  | 'risks'
  | 'next'
  | 'repo'
  | 'custom'

/** Un bloque del handoff. Las secciones vacías no se guardan. */
export type Section = {
  id: SectionId
  title: string
  body: string
  provenance: Provenance
}

/** Estado Git registrado al guardar. */
export type GitRef = {
  branch: string | null
  head: string | null
  dirty: string[]
}

/** ready: handoff guardado por el usuario; checkpoint: puntero automático de recuperación. */
export type HandoffStatus = 'ready' | 'checkpoint'

export type HandoffMeta = {
  v: 1
  id: string
  name: string
  project: { key: string; label: string }
  status: HandoffStatus
  createdAt: number
  updatedAt: number
  sessionId: string | null
  model: string | null
  git: GitRef
  /** Archivos tocados en la sesión (rutas relativas al repositorio). */
  files: string[]
  source: 'haiku' | 'deterministic'
}

export type Handoff = { meta: HandoffMeta; sections: Section[] }

/** Fila de la lista: lo mínimo para dibujarla sin releer los archivos. */
export type HandoffRow = {
  id: string
  name: string
  status: HandoffStatus
  updatedAt: number
  branch: string | null
  head: string | null
  sessionId: string | null
}

/** Resultado de comparar el estado guardado con el repositorio actual. */
export type Drift = {
  level: 'fresh' | 'changed' | 'stale'
  notes: string[]
}

export type PaneView = 'list' | 'preview' | 'edit'

/** Borrador en edición: el texto Markdown es la única fuente de verdad. */
export type Preview = {
  meta: HandoffMeta
  draft: string
  original: string
  isNew: boolean
}

/** Confirmación pendiente. */
export type Confirm = {
  kind: 'delete' | 'resume'
  id: string
  summary: string
  notes: string[]
} | null

export type Notice = { tone: 'info' | 'success' | 'warning' | 'error'; text: string } | null

declare module 'claude-code' {
  interface PluginState {
    'session-handoff': {
      rows: Shaped<HandoffRow[]>
      selected: Shaped<string | null>
      drift: Shaped<Drift | null>
      view: Shaped<PaneView>
      preview: Shaped<Preview | null>
      confirm: Shaped<Confirm>
      notice: Shaped<Notice>
      busy: Shaped<string | null>
      /** Rama y HEAD actuales, para marcar filas sin lanzar git por cada una. */
      current: Shaped<{ branch: string | null; head: string | null } | null>
      isPaneOpen: boolean
      /** El contexto superó el umbral de aviso: la banda muestra «save soon». */
      isContextHigh: boolean
      now: number
    }
  }
}
