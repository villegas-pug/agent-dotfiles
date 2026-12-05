// Contrato de estado de GitFlow: cada valor que el mod guarda en $.state.

/** Tipo de cambio de un archivo del working tree. */
export type FileKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'conflict'

/** Un archivo con cambios según `git status --porcelain=v2`. */
export type FileChange = {
  path: string
  /** Ruta original en un renombrado. */
  origPath?: string
  kind: FileKind
  isUntracked: boolean
}

/** Operación de git a medio terminar que bloquea las acciones. */
export type InProgress = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null

/** Fotografía del repositorio; `hash` cambia solo si cambia algo visible. */
export type RepoSnapshot = {
  root: string
  name: string
  branch: string | null
  isDetached: boolean
  upstream: string | null
  remote: string | null
  ahead: number
  behind: number
  files: FileChange[]
  inProgress: InProgress
  /** Hooks de git presentes (core.hooksPath, .husky, .git/hooks). */
  hookSource: string | null
  hash: string
}

/** Estado de la sincronización remota (fetch en segundo plano). */
export type SyncStatus = {
  phase: 'idle' | 'fetching' | 'offline' | 'auth' | 'error'
  lastFetchAt: number | null
  nextFetchAt: number
  failures: number
  message: string | null
}

/** Acciones que modifican el repositorio. */
export type GitAction = 'pull' | 'commit' | 'push' | 'publish' | 'commitPush' | 'discard' | 'undo'

/** Mensaje sugerido, ligado al diff del que salió. */
export type Suggestion = {
  key: string
  message: string
  source: 'ai' | 'heuristic'
}

/** Operación en ejecución. */
export type Busy = { action: GitAction | 'fetch'; label: string } | null

/** Confirmación pendiente de una acción (aprobación explícita). */
export type Confirm = {
  action: GitAction
  summary: string
  /** Aviso que exige un segundo clic (p. ej. hooks que no se ejecutarán). */
  warning: string | null
  step: 1 | 2
  /** discard: rutas exactas que el usuario vio al confirmar. */
  paths?: string[]
  /** undo: commit del stash con la copia de seguridad. */
  sha?: string
} | null

/** Mensaje contextual tras una operación. */
export type Notice = {
  tone: 'info' | 'success' | 'warning' | 'error'
  text: string
  /** Tras un discard: copia de seguridad que Undo puede reaplicar. */
  undoSha?: string
} | null

/** Vista activa del panel expandido. */
export type PaneView = 'summary' | 'files' | 'diff' | 'edit'

/** Diff de un archivo cargado bajo demanda. */
export type DiffView = { path: string; patch: string | null; note: string | null } | null

declare module 'claude-code' {
  interface PluginState {
    gitflow: {
      snapshot: Shaped<RepoSnapshot | null>
      sync: Shaped<SyncStatus>
      /** Rutas cuya selección por defecto el usuario invirtió. */
      toggled: Shaped<string[]>
      suggestion: Shaped<Suggestion | null>
      /** Clave del diff actual de los seleccionados (null: sin calcular). */
      diffKey: Shaped<string | null>
      draft: Shaped<string | null>
      isGenerating: boolean
      busy: Shaped<Busy>
      confirm: Shaped<Confirm>
      notice: Shaped<Notice>
      view: Shaped<PaneView>
      diff: Shaped<DiffView>
      focusHint: string | null
      isPaneOpen: boolean
      now: number
    }
  }
}
