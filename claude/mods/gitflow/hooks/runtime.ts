// Contexto compartido de la sesión: repositorio detectado y opciones del usuario.
import type { PluginOptions } from 'claude-code'
import type { Language } from './ai/suggest'
import type { RepoContext } from './git/snapshot'

export const PANE_ID = 'gitflow'
export const VERSION = '1.0'

export type Options = {
  fetchIntervalMs: number
  language: Language
  palette: 'auto' | 'dark' | 'light'
  isAiEnabled: boolean
}

// `$` nunca se guarda en un objeto (regla del motor): viaja como parámetro.
export type Runtime = {
  repo: RepoContext | null
  options: Options
}

export function readOptions(options: PluginOptions): Options {
  const seconds = Number(options['fetchIntervalSec'] ?? 120)
  return {
    fetchIntervalMs: Math.max(30, Number.isFinite(seconds) ? seconds : 120) * 1000,
    language: options['commitLanguage'] === 'en' ? 'en' : 'es',
    palette: options['palette'] === 'light' ? 'light' : options['palette'] === 'dark' ? 'dark' : 'auto',
    isAiEnabled: options['ai'] !== 'off',
  }
}
