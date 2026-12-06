// Contrato de estado de Agent Control Center: cada valor que el mod guarda en $.state.

/** Procedencia de un dato: registrado, detectado por Herdr, inferido de transcripciones o desconocido. */
export type Provenance = 'reg' | 'det' | 'inf' | '?'

/** Valor con su procedencia; `null` cuando no se sabe (nunca se inventa). */
export type Field = { value: string | null; provenance: Provenance }

/** Agente tal como lo informa `herdr agent list` (campos opcionales: Herdr puede omitirlos). */
export type LiveAgent = {
  harness: string | null
  name: string | null
  /** Identificador de sesión nativa del arnés (transcripción). */
  session: string | null
  status: string
  cwd: string | null
  isFocused: boolean
  paneId: string
  tabId: string
  workspaceId: string
  terminalId: string
  title: string | null
  stateSeq: number | null
  completionSeq: number | null
  isScreenDetectionSkipped: boolean
}

/** Vista conciliada de un agente. */
export type AgentView = {
  live: LiveAgent
  name: string
  harness: string
  origin: Provenance
  model: Field
  reasoning: Field
  mode: Field
  sandbox: Field
  approval: Field
  task: string | null
  /** Estado funcional registrado (Ready, Working, Reviewing, Completed…); null si solo hay estado nativo. */
  functional: string | null
  note: string | null
  /** Ejecución a la que pertenece (nombre del directorio run-…). */
  run: string | null
  /** Quién creó la ejecución: el mod la puede operar; la de la skill es de solo lectura. */
  runOwner: 'skill' | 'plugin' | null
  isOrchestrator: boolean
  /** Panel de la sesión de Claude Code que aloja el mod. */
  isHost: boolean
  transcript: string | null
}

export type Counters = {
  total: number
  active: number
  pending: number
  done: number
  inbox: number
  plans: number
}

/** Opción de un diálogo reconocido. */
export type ChoiceRole = 'approveOnce' | 'reject' | 'choice' | 'elevating'
export type Choice = {
  index: number
  label: string
  /** Tecla que se envía (atajo anunciado o número de opción). */
  key: string
  role: ChoiceRole
  isAllowed: boolean
  reason: string | null
}

export type RequestKind = 'permission' | 'question' | 'planApproval' | 'unrecognized'

/** Solicitud de un agente bloqueado. */
export type InboxRequest = {
  id: string
  agent: string
  harness: string
  paneId: string
  terminalId: string
  workspaceId: string
  seq: number | null
  fingerprint: string
  rule: string | null
  kind: RequestKind
  question: string
  detail: string[]
  options: Choice[]
  screen: string
  ts: number
  /** Aprobación retenida (p. ej. plan nativo de un agente registrado en Plan). */
  withheld: string | null
}

export type PlanStatus = 'pending' | 'approved' | 'changes' | 'rejected'
export type PlanVersion = { n: number; hash: string; source: string; content: string; ts: number }
export type PlanComment = { ts: number; text: string; version: number }
export type PlanDoc = {
  key: string
  agent: string
  harness: string
  model: string | null
  task: string | null
  versions: PlanVersion[]
  status: PlanStatus
  comments: PlanComment[]
}

/** Entrada de auditoría `acc/v1`. */
export type Envelope = {
  schema: 'acc/v1'
  kind: 'event' | 'request' | 'decision' | 'plan' | 'result' | 'message'
  ts: number
  agent: string | null
  pane_id: string | null
  workspace_id: string | null
  event: string
  data: unknown
}

/** Agente de una ejecución con su respuesta (pestaña Results). */
export type ResultItem = {
  /** Directorio de la ejecución. */
  dir: string
  run: string
  harness: string
  mode: string
  isPaused: boolean
  hasTurn: boolean
  checkpoints: string[]
  isVerified: boolean
  evidence: string | null
  warning: string | null
  agent: string
  status: string
  stage: string
  paneId: string | null
  summary: string | null
  note: string | null
  isOperable: boolean
}

/** Etiqueta legible de un workspace o de un tab de Herdr: `label` y `number` tal como los informa la CLI. */
export type Place = { label: string; number: number | null }

/** Etiquetas por id. Vacío si Herdr no las entrega: nunca se inventan ni se derivan del id (es opaco). */
export type Places = { workspaces: Record<string, Place>; tabs: Record<string, Place> }

export type OrchestratorChoice = { terminalId: string; paneId: string; name: string }

/** Fotografía que escribe el monitor; la UI solo la lee. */
export type Snapshot = {
  agents: AgentView[]
  requests: InboxRequest[]
  plans: PlanDoc[]
  results: ResultItem[]
  activity: Envelope[]
  counters: Counters
  orchestrator: OrchestratorChoice | null
  hostPane: string | null
  places: Places
  error: string | null
  at: number
  hash: string
}

export type Tab = 'agents' | 'inbox' | 'plans' | 'results' | 'activity' | 'delegate'

/** Operación en curso. */
export type Busy = { label: string } | null

/** Confirmación pendiente de una acción con efectos. */
export type Confirm = {
  action: string
  /** Objetivo: terminal, solicitud, plan o ejecución según la acción. */
  target: string
  summary: string
  warning: string | null
  /** Datos de la acción (p. ej. índice de opción, decisión del plan). */
  payload: Record<string, string>
} | null

export type Notice = { tone: 'info' | 'success' | 'warning' | 'error'; text: string } | null

/** Texto libre que el usuario está escribiendo en el panel. */
export type Draft = {
  purpose: 'message' | 'comment' | 'evidence' | 'summary' | 'verify' | 'followup' | 'ask' | 'field'
  target: string
  text: string
  /** Dato del paso anterior (p. ej. la evidencia mientras se escribe el resumen). */
  carry?: string | null
} | null

/** Agente del formulario de Delegate (valores tal como se enviarán a la validación). */
export type AgentDraft = {
  name: string
  harness: string
  mode: string
  permission: string
  model: string
  effort: string
  task: string
  deliverable: string
  isolation: string
  strict_read_only: boolean
  allow_plan_approximation: boolean
  confirm_bypass: boolean
}

/** Capacidades resumidas de un arnés para el formulario. */
export type HarnessInfo = {
  kind: string
  version: string | null
  auth: string
  permissions: string[]
  models: { id: string; efforts: string[] }[]
  modelInput: 'catalog' | 'free'
  efforts: string[]
  notes: string[]
}

/** Plan validado y pendiente de confirmación. */
export type Review = {
  token: string
  strategy: string
  lines: string[]
  bypass: string[]
  /** Configuración exacta que se validó (se revalida al lanzar). */
  config: string
}

export type DelegateForm = {
  objective: string
  strategy: string
  agents: AgentDraft[]
  selected: number
  harnesses: Record<string, HarnessInfo>
  review: Review | null
  error: string | null
}

/** Salida mostrada en el panel (logs de un agente, respuesta, plan exportado). */
export type Output = { title: string; text: string } | null

/** Visor de planes: versión mostrada y modo. */
export type PlanView = { key: string; version: number; isDiff: boolean } | null

/** Filtro de estado de la lista de agentes. Pending = pide decisión del usuario; Blocked = bloqueo o fallo. */
export type StateFilter = 'all' | 'active' | 'pending' | 'blocked' | 'done'

/** Filtro por tipo de la pestaña Activity. */
export type ActivityKind = 'all' | 'event' | 'message' | 'decision' | 'plan'

/** Estado solo de interfaz del panel (filtros, búsqueda, divulgación, ventana de la lista). Sin efectos en agentes. */
export type PaneUi = {
  filter: StateFilter
  query: string
  /** Campo de búsqueda visible. */
  isSearching: boolean
  /** Workspaces colapsados por el usuario (id → true); ausente = expandido. */
  collapsed: Record<string, boolean>
  activityKind: ActivityKind
  /** Detalle abierto por pestaña; ausente = valor por defecto de la pestaña. */
  detailOpen: Record<string, boolean>
  /** Secciones plegables abiertas del detalle (clave `tab:sección`). */
  sections: Record<string, boolean>
  /** Propietario del menú Actions abierto (clave de la fila); null = ninguno. */
  menu: string | null
  isInfoOpen: boolean
  /** Pestaña cuyo visor ampliado está abierto. */
  zoom: Tab | null
  /** Primera fila visible de la lista por pestaña (la ventana sigue a la selección). */
  offset: Record<string, number>
}

declare module 'claude-code' {
  interface PluginState {
    'agent-control-center': {
      snapshot: Shaped<Snapshot | null>
      tab: Shaped<Tab>
      /** Elemento seleccionado por pestaña (terminal, solicitud, plan o resultado). */
      selected: Shaped<Record<string, string>>
      busy: Shaped<Busy>
      confirm: Shaped<Confirm>
      notice: Shaped<Notice>
      draft: Shaped<Draft>
      planView: Shaped<PlanView>
      output: Shaped<Output>
      delegate: Shaped<DelegateForm>
      /** Estado solo de interfaz del panel (filtros, búsqueda, divulgación, ventana). */
      paneUi: Shaped<PaneUi>
      isPaneOpen: boolean
      now: number
    }
  }
}
