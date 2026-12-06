// Parseo puro de las respuestas de la CLI de Herdr (sin $): agentes, códigos de error y límites.
import type { LiveAgent, Place } from '../../types'

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** Agente de `agent list` / `agent get`. Devuelve null si falta `pane_id`. */
export function parseAgent(raw: unknown): LiveAgent | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const paneId = str(item['pane_id'])
  if (!paneId) return null
  const session = item['agent_session'] as Record<string, unknown> | undefined
  return {
    harness: str(item['agent']),
    name: str(item['name']) ?? str(item['agent_name']),
    session: str(session?.['value']),
    status: str(item['agent_status']) ?? 'unknown',
    cwd: str(item['cwd']),
    isFocused: item['focused'] === true,
    paneId,
    tabId: str(item['tab_id']) ?? '',
    workspaceId: str(item['workspace_id']) ?? '',
    terminalId: str(item['terminal_id']) ?? '',
    title: str(item['terminal_title_stripped']),
    stateSeq: num(item['state_change_seq']),
    completionSeq: num(item['completion_seq']),
    isScreenDetectionSkipped: item['screen_detection_skipped'] === true,
  }
}

export function parseAgents(value: unknown): LiveAgent[] {
  return Array.isArray(value) ? value.map(parseAgent).filter((agent): agent is LiveAgent => agent !== null) : []
}

/** Convierte una lista de `workspace list` / `tab list` en etiquetas por id. Ignora entradas sin id o sin `label`. */
function parsePlaces(value: unknown, idKey: string): Record<string, Place> {
  const places: Record<string, Place> = {}
  if (!Array.isArray(value)) return places
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const id = str(item[idKey])
    const label = str(item['label'])
    if (id && label) places[id] = { label, number: num(item['number']) }
  }
  return places
}

export const parseWorkspaces = (value: unknown): Record<string, Place> => parsePlaces(value, 'workspace_id')
export const parseTabs = (value: unknown): Record<string, Place> => parsePlaces(value, 'tab_id')

/** Nombre visible: nombre de Herdr si existe; si no, el identificador del panel. */
export function agentLabel(agent: LiveAgent): string {
  return agent.name ?? agent.paneId
}

/** Código de error estable de una respuesta JSON de Herdr; `herdr_error` si no hay uno válido. */
export function errorCode(stdout: string, stderr: string): string {
  for (const stream of [stderr, stdout]) {
    try {
      const code = (JSON.parse(stream.trim()) as { error?: { code?: unknown } })?.error?.code
      if (typeof code === 'string' && /^[a-z_]+$/.test(code)) return code
    } catch {
      // No es JSON.
    }
  }
  return 'herdr_error'
}

/** Traduce un fallo de la CLI a un código estable y un mensaje legible. */
export function failure(args: readonly string[], stdout: string, stderr: string): { code: string; message: string } {
  if (args[0] === 'status' && stderr.toLowerCase().includes('permissiondenied')) {
    return {
      code: 'herdr_access_denied',
      message: 'El ejecutor de comandos del anfitrión no puede acceder al servidor de Herdr.',
    }
  }
  const code = errorCode(stdout, stderr)
  return { code, message: `Herdr: ${args.slice(0, 2).join(' ')} (${code}).` }
}

/**
 * Límite de línea de comandos antes de lanzar. Windows: aproximación de `list2cmdline` en unidades
 * UTF-16 (comillas y separador incluidos); Unix: el argumento más largo.
 */
export function exceedsCommandLength(args: readonly string[], isWindows: boolean): boolean {
  if (isWindows) return args.reduce((total, arg) => total + arg.length + 3, 0) > 27_000
  return Math.max(0, ...args.map(arg => new TextEncoder().encode(arg).length)) > 96_000
}

/** `.result` de una respuesta `{"id","result":{…}}`; la respuesta entera si no lo tiene. */
export function resultOf(stdout: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(stdout.replace(/^﻿/, '').trim()) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return null
    const result = parsed['result']
    return result && typeof result === 'object' ? (result as Record<string, unknown>) : parsed
  } catch {
    return null
  }
}
