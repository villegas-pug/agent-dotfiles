// Tipos persistidos de una ejecución (formato `state.json` compatible con la skill herdr-orchestrator).
// Se conservan en snake_case porque es el formato en disco que también escribe la skill Python.

export const STRATEGIES = ['Parallel', 'Sequential', 'Collaborative', 'Pipeline', 'Auto'] as const
export const MODES = ['Plan', 'Build', 'Auto'] as const
export const PERMISSIONS = ['Default', 'Manual', 'Auto', 'Bypass'] as const
export const MAX_AGENTS = 32

export type GitInfo = { root: string; git_dir?: string; head: string | null; branch?: string | null; dirty: boolean }

/** Agente validado y normalizado (equivale a `normalize_agent` de la skill). */
export type AgentSpec = {
  name: string
  harness: string
  mode: string
  permission: string
  model: string
  effort: string
  native_agent: string
  cwd: string
  task: string
  scope: string[]
  depends_on: string[]
  isolation: string
  strict_read_only: boolean
  allow_plan_approximation: boolean
  allow_unknown_auth: boolean
  confirm_bypass: boolean
  deliverable: string
  git?: GitInfo | null
}

export type Identity = { terminal_id: string | null; native_id?: string | null; native_kind?: string | null }

export type Turn = {
  marker: string
  before_state: number | null
  before_completion: number | null
  activity: boolean
  before_lines: string[]
}

export type AgentRecord = {
  status: string
  stage: string
  pane_id: string | null
  cwd: string
  checkpoints: string[]
  identity?: Identity | null
  turn?: Turn | null
  note?: string | null
  native_status?: string | null
  summary?: string | null
  evidence?: string | null
  follow_up?: string | null
  verified_by_user?: string | null
  prepared_session?: string | null
  launch_warning?: string | null
  dispatch_warning?: string | null
  expected_worktree?: string | null
}

export type Caller = { pane_id: string; tab_id: string; workspace_id: string; cwd: string }

/** Lanzamiento nativo resuelto por el adaptador (mismo formato que la skill y el plugin Rust). */
export type Launch = {
  args: string[]
  /** Modelo nativo (OpenCode: `{ id, providerID, variant? }`). */
  model?: unknown
  /** Agente nativo (OpenCode). */
  agent?: string | null
  /** Reglas de permisos aplicadas a la sesión (OpenCode solo lectura estricta). */
  rules?: unknown[] | null
  /** Comprobaciones que el usuario debe hacer en el panel antes del primer encargo. */
  checkpoints: string[]
}

/** Contexto de planificación: servidor, panel de origen, layout de su pestaña y agentes vivos. */
export type Context = {
  herdr: unknown
  caller: Caller
  layout: Layout
  herdrKinds: string[]
  liveNames: string[]
}

export type Layout = { zoomed?: boolean; panes?: { pane_id?: string; rect?: { width?: number; height?: number } }[] }

export type Plan = {
  agents: AgentSpec[]
  objective: string
  strategy: string
  allow_compact?: boolean
  ack_dirty_baseline?: boolean
  caller: Caller
  herdr: unknown
  geometry?: Record<string, [number, number]>
  verification?: Record<string, unknown>
  launch: Record<string, Launch>
  confirmation?: string
}

export type RunState = {
  version: number
  run: string
  socket: string | null
  owner?: 'skill' | 'plugin'
  plan: Plan
  paused: boolean
  agents: Record<string, AgentRecord>
}

/** Ejecución leída de disco con su directorio. */
export type LoadedRun = { dir: string; state: RunState; isLegacy: boolean }
