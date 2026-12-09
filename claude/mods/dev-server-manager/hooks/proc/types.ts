// Contrato único de procesos del sistema. Cada SO lo implementa en su archivo (win32.ts, posix.ts).
// Los servidores se lanzan DESACOPLADOS de Claude Code: `$.process.spawn` los mataría al recargar el
// mod o al cerrar la sesión. Ningún método usa un shell para interpretar datos del usuario salvo el
// propio comando de arranque, que el usuario confirmó.

export type LaunchRequest = {
  /** Identificador único del servicio dentro del proyecto (se usa en el marcador). */
  key: string
  /** Carpeta de ejecución absoluta. */
  cwd: string
  command: string
  /** Archivo donde se redirigen stdout y stderr. */
  logPath: string
}

export type LaunchResult =
  | { isOk: true; pid: number; create: string; marker: string }
  | { isOk: false; message: string }

/** Identidad de un proceso lanzado: PID + hora de creación + marcador en su línea de comandos. */
export type ProbeTarget = { id: string; pid: number; create: string; marker: string }

export type ProbeItem = {
  id: string
  isAlive: boolean
  /** El PID sigue siendo el proceso que lanzamos (misma hora de creación y marcador). */
  isSame: boolean
  /** Puertos TCP en escucha de ese proceso y sus descendientes. */
  ports: number[]
}

export type PortOwner = { port: number; pid: number; name: string }

export type ProbeResult = { items: ProbeItem[]; owners: PortOwner[] }

/** `foreign`: el PID ya no es el proceso lanzado y no se tocó; `failed`: el SO no pudo detenerlo. */
export type KillResult = { isOk: true } | { isOk: false; reason: 'foreign' | 'failed'; message: string }

/** Descriptor del SO; las operaciones son funciones declaradas de platform.ts (el motor solo sigue `$` hacia ellas). */
export type Platform = { sysname: string; isWindows: boolean }

/** Extrae el primer objeto JSON de una salida que puede traer BOM o líneas ajenas. */
export function extractJson<T>(output: string): T | null {
  const start = output.indexOf('{')
  const end = output.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(output.slice(start, end + 1)) as T
  } catch {
    return null
  }
}
