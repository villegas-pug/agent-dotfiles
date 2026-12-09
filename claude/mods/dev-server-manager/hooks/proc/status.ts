// Estado real de un servicio. Función pura: «iniciado» no es «disponible».
// Running exige proceso vivo con la identidad que lanzamos Y un puerto TCP en escucha dentro de su árbol.
import type { ServiceConfig, ServiceRecord, ServiceView } from '../../types'
import type { ProbeItem } from './types'

/** Servicios sin puerto (`port: null`) se consideran disponibles tras este margen con el proceso vivo. */
const NO_PORT_GRACE_MS = 3_000

/** Depuradores que abren puerto antes que HTTP (JDWP de Quarkus/Spring, `--inspect` de Node). */
const DEBUG_PORTS = new Set([5005, 9229, 9230])

/** Prefiere el puerto esperado; si el servidor escucha en otro, informa el de menor número. */
export function pickPort(ports: readonly number[], expected: number | null | undefined): number | undefined {
  if (typeof expected === 'number' && ports.includes(expected)) return expected
  return ports.filter(port => !DEBUG_PORTS.has(port)).sort((a, b) => a - b)[0]
}

export type StatusInput = {
  config: ServiceConfig
  record: ServiceRecord | undefined
  probe: ProbeItem | undefined
  now: number
}

export function deriveStatus({ config, record, probe, now }: StatusInput): ServiceView {
  const id = config.id
  if (!record) return { id, status: 'stopped' }
  const startedAt = record.launchedAt
  const isStopRequested = record.stopRequestedAt !== undefined
  const timeoutMs = config.startTimeoutSec * 1000

  // Sin lectura del SO todavía: optimista mientras no venza el plazo de arranque.
  if (!probe) {
    return now - startedAt < timeoutMs ? { id, status: isStopRequested ? 'stopping' : 'starting', pid: record.pid, startedAt } : { id, status: 'error', message: 'Status unknown', pid: record.pid }
  }

  if (!probe.isSame) {
    // El proceso terminó (o su PID ya es de otro): fin limpio si lo pedimos nosotros, error si no.
    return isStopRequested ? { id, status: 'stopped' } : { id, status: 'error', message: probe.isAlive ? 'The PID now belongs to another process' : 'The process exited' }
  }

  if (isStopRequested) return { id, status: 'stopping', pid: record.pid, startedAt }

  const port = pickPort(probe.ports, config.port)
  if (port !== undefined) {
    const isMoved = typeof config.port === 'number' && port !== config.port
    return {
      id,
      status: 'running',
      pid: record.pid,
      port,
      url: `http://localhost:${port}`,
      startedAt,
      ...(isMoved ? { message: `Listening on :${port}, expected :${config.port}` } : {}),
    }
  }

  if (config.port === null) {
    return now - startedAt >= NO_PORT_GRACE_MS ? { id, status: 'running', pid: record.pid, startedAt } : { id, status: 'starting', pid: record.pid, startedAt }
  }
  if (now - startedAt < timeoutMs) return { id, status: 'starting', pid: record.pid, startedAt }
  return { id, status: 'error', pid: record.pid, startedAt, message: `No port listening after ${config.startTimeoutSec}s` }
}
