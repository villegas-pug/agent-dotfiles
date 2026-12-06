// Contexto compartido de la sesión: opciones del usuario, panel anfitrión y raíz de estado.
import type { EngineInterface, PluginOptions } from 'claude-code'
import { joinPath } from './util'

export const PANE_ID = 'agent-control-center'
export const PLUGIN_ID = 'agent-control-center'
export const VERSION = '0.1'

export type Options = {
  refreshMs: number
  palette: 'auto' | 'dark' | 'light'
}

// `$` nunca se guarda en un objeto (regla del motor): viaja como parámetro.
export type Runtime = {
  options: Options
  /** Raíz de estado en disco (ejecuciones, planes, actividad). */
  root: string
  /** Panel de Herdr de la sesión anfitriona (`HERDR_PANE_ID`); null fuera de Herdr. */
  hostPane: string | null
  /** Directorio temporal del sistema (ejecuciones de la skill Python). */
  tempDir: string | null
  /** Directorio personal del usuario (transcripciones). */
  home: string | null
  /** Variables de ubicación de Claude Code y Codex. */
  claudeDir: string | null
  codexDir: string | null
  isInsideHerdr: boolean
  /** Servidor de Herdr de esta sesión (las ejecuciones se ligan a él). */
  socket: string | null
}

export function readOptions(options: PluginOptions): Options {
  const seconds = Number(options['refreshSec'] ?? 3)
  return {
    refreshMs: Math.max(2, Number.isFinite(seconds) ? seconds : 3) * 1000,
    palette: options['palette'] === 'light' ? 'light' : options['palette'] === 'dark' ? 'dark' : 'auto',
  }
}

/** Raíz de estado: ACC_STATE_DIR → %LOCALAPPDATA% (Windows) → XDG_STATE_HOME/~/.local/state → temporal. */
export function stateRoot(env: Record<string, string | undefined>): string {
  if (env['ACC_STATE_DIR']) return env['ACC_STATE_DIR']
  if (env['LOCALAPPDATA']) return joinPath(env['LOCALAPPDATA'], PLUGIN_ID)
  if (env['XDG_STATE_HOME']) return joinPath(env['XDG_STATE_HOME'], PLUGIN_ID)
  if (env['HOME']) return joinPath(env['HOME'], '.local', 'state', PLUGIN_ID)
  return joinPath(env['TEMP'] ?? env['TMPDIR'] ?? '/tmp', PLUGIN_ID)
}

/** Lee el entorno una vez por sesión y construye el runtime (nombres literales: el motor los lista). */
export async function createRuntime($: EngineInterface, options: Options): Promise<Runtime> {
  const env: Record<string, string | undefined> = {
    ACC_STATE_DIR: (await $.env.get('ACC_STATE_DIR')) ?? undefined,
    LOCALAPPDATA: (await $.env.get('LOCALAPPDATA')) ?? undefined,
    XDG_STATE_HOME: (await $.env.get('XDG_STATE_HOME')) ?? undefined,
    HOME: (await $.env.get('HOME')) ?? undefined,
    USERPROFILE: (await $.env.get('USERPROFILE')) ?? undefined,
    TEMP: (await $.env.get('TEMP')) ?? undefined,
    TMP: (await $.env.get('TMP')) ?? undefined,
    TMPDIR: (await $.env.get('TMPDIR')) ?? undefined,
    HERDR_PANE_ID: (await $.env.get('HERDR_PANE_ID')) ?? undefined,
    HERDR_ENV: (await $.env.get('HERDR_ENV')) ?? undefined,
    CLAUDE_CONFIG_DIR: (await $.env.get('CLAUDE_CONFIG_DIR')) ?? undefined,
    CODEX_HOME: (await $.env.get('CODEX_HOME')) ?? undefined,
    HERDR_SOCKET_PATH: (await $.env.get('HERDR_SOCKET_PATH')) ?? undefined,
  }
  const home = env['USERPROFILE'] ?? env['HOME'] ?? null
  return {
    options,
    root: stateRoot(env),
    hostPane: env['HERDR_PANE_ID'] ?? null,
    tempDir: env['TEMP'] ?? env['TMP'] ?? env['TMPDIR'] ?? null,
    home,
    claudeDir: env['CLAUDE_CONFIG_DIR'] ?? (home ? joinPath(home, '.claude') : null),
    codexDir: env['CODEX_HOME'] ?? (home ? joinPath(home, '.codex') : null),
    isInsideHerdr: env['HERDR_ENV'] === '1',
    socket: env['HERDR_SOCKET_PATH'] ?? null,
  }
}
