// Contrato de Dev Server Manager: tipos del dominio y cada valor que el mod guarda en $.state.

/** Rol del servicio: decide si se ofrece «Open» y cómo se ordena en el panel. */
export type Role = 'frontend' | 'backend'

/** Servicio validado por el usuario; es lo único que se persiste por proyecto. */
export type ServiceConfig = {
  /** Slug estable derivado de la carpeta y la tecnología. */
  id: string
  name: string
  role: Role
  /** Etiqueta legible de la tecnología (Angular, Spring Boot…). */
  tech: string
  /** Carpeta de ejecución relativa a la raíz del proyecto, con «/» (`.` para la raíz). */
  cwd: string
  /** Línea de comandos tal como se ejecuta en el shell de la plataforma. */
  command: string
  /** Puerto esperado. `null`: el servicio no escucha puertos (solo se vigila el proceso). */
  port?: number | null
  startTimeoutSec: number
  /** Manifiesto que justificó la detección, relativo a la raíz. */
  source: string
}

/** Otra forma válida de arrancar el mismo servicio (otro script del proyecto). */
export type Alternative = { label: string; command: string }

/** Propuesta de detección pendiente de confirmación. */
export type Candidate = ServiceConfig & {
  alternatives: Alternative[]
  /** Cuerpo del script elegido, solo para mostrarlo al confirmar. */
  scriptBody?: string
  isIncluded: boolean
}

/** Carpeta con manifiestos de la que las reglas no pudieron deducir un comando. */
export type Unresolved = { dir: string; manifests: string[] }

/** Registro persistido por proyecto. */
export type ProjectConfig = {
  root: string
  services: ServiceConfig[]
  /** Manifiestos vigilados y su huella al confirmar. */
  watched: Record<string, string>
  confirmedAt: number
}

/** Proceso lanzado por el mod: permite reconocerlo en otra sesión. */
export type ServiceRecord = {
  pid: number
  /** Hora de creación del proceso según el SO (parte de la identidad). */
  create: string
  /** Texto único presente en la línea de comandos del proceso raíz (parte de la identidad). */
  marker: string
  logPath: string
  launchedAt: number
  /** Marca de «Stop» pedido: el fin del proceso no es un error. */
  stopRequestedAt?: number
}

export type Status = 'running' | 'starting' | 'stopping' | 'stopped' | 'error'

/** Estado calculado de un servicio, listo para dibujar. */
export type ServiceView = {
  id: string
  status: Status
  pid?: number
  /** Puerto real en escucha (puede diferir del esperado). */
  port?: number
  url?: string
  startedAt?: number
  /** Último error del log o motivo del estado. */
  message?: string
}

/** Puerto esperado ocupado por otro proceso: el usuario decide. */
export type Conflict = { id: string; port: number; pid: number; name: string; isManaged: boolean }

export type Tone = 'info' | 'success' | 'warning' | 'error'
export type Notice = { tone: Tone; text: string } | null

export type PaneView =
  | { name: 'services' }
  | { name: 'review' }
  | { name: 'logs'; id: string }
  | { name: 'edit'; id: string }

export type LogLevel = 'error' | 'warn' | 'info'
export type LogLine = { text: string; level: LogLevel }
export type LogsView = { id: string; lines: LogLine[]; isPaused: boolean; onlyIssues: boolean; note: string | null } | null

/** Proyecto tal como lo dibuja el panel. */
export type ProjectView = {
  root: string
  name: string
  services: ServiceConfig[]
  isConfirmed: boolean
  /** Los manifiestos cambiaron desde la confirmación. */
  staleReason: string | null
  /** Servicios que la detección encontró sin que el usuario los haya confirmado aún. */
  detected: number
}

/** Revisión pendiente: propuestas que el usuario acepta, edita o descarta antes del primer arranque. */
export type Draft = { candidates: Candidate[]; unresolved: Unresolved[] } | null

declare module 'claude-code' {
  interface PluginState {
    'dev-server-manager': {
      project: Shaped<ProjectView | null>
      services: Shaped<ServiceView[]>
      view: Shaped<PaneView>
      logs: Shaped<LogsView>
      draft: Shaped<Draft>
      conflict: Shaped<Conflict | null>
      notice: Shaped<Notice>
      /** Texto de la operación en curso (null: ninguna). */
      busy: string | null
      isPaneOpen: boolean
      now: number
    }
  }
}
