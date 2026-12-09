// Contexto compartido de la sesión: proyecto, plataforma y opciones del usuario.
import type { PluginOptions } from 'claude-code'
import type { ServiceConfig, ServiceRecord } from '../types'
import { joinPath } from './util'
import type { Platform } from './proc/types'
import { projectKey } from './store'

export const PANE_ID = 'dev-server-manager'
export const VERSION = '0.1'

export type Options = {
  onExit: 'keep' | 'stop'
  isAiEnabled: boolean
  palette: 'auto' | 'dark' | 'light'
}

// `$` nunca se guarda en un objeto (regla del motor): viaja como parámetro.
export type Runtime = {
  root: string
  name: string
  options: Options
  platform: Platform
  /** Carpeta de datos del mod (`CLAUDE_PLUGIN_DATA`): aquí viven los logs. */
  dataDir: string
  /** Servicios confirmados del proyecto. */
  services: ServiceConfig[]
  /** Procesos lanzados por el mod en este proyecto (reflejo de `$.store`). */
  records: Record<string, ServiceRecord>
  /** Motivo de error ya leído del log, para no releerlo en cada sondeo. */
  errorNotes: Map<string, string>
}

export function readOptions(options: PluginOptions): Options {
  return {
    onExit: options['onExit'] === 'stop' ? 'stop' : 'keep',
    isAiEnabled: options['ai'] !== 'off',
    palette: options['palette'] === 'light' ? 'light' : options['palette'] === 'dark' ? 'dark' : 'auto',
  }
}

export function logPathFor(rt: Runtime, serviceId: string): string {
  return joinPath(joinPath(rt.dataDir, 'logs'), `${projectKey(rt.root)}-${serviceId}.log`)
}
