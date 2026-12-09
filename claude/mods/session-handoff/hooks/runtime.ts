// Contexto compartido de la sesión: opciones del usuario y proyecto detectado.
import type { PluginOptions } from 'claude-code'
import type { Project } from './project'

export const PANE_ID = 'session-handoff'
export const VERSION = '1.0'

export type Options = {
  isAiEnabled: boolean
  alertPercent: number
  maxPerProject: number
  palette: 'auto' | 'dark' | 'light'
}

// `$` nunca se guarda en un objeto (regla del motor): viaja como parámetro.
export type Runtime = {
  options: Options
  project: Project | null
  /** Carpeta de trabajo de la sesión; desde ahí se ejecuta git. */
  cwd: string
}

const num = (value: unknown, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function readOptions(options: PluginOptions): Options {
  return {
    isAiEnabled: options['ai'] !== 'off',
    alertPercent: Math.min(100, Math.max(0, num(options['alertPercent'], 80))),
    maxPerProject: Math.max(1, Math.round(num(options['maxPerProject'], 20))),
    palette: options['palette'] === 'light' ? 'light' : options['palette'] === 'dark' ? 'dark' : 'auto',
  }
}
