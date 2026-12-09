// Operaciones de procesos del sistema. Son funciones declaradas (no métodos de un objeto): el motor
// solo sigue `$` hacia declaraciones de función. Cada una delega en la implementación del SO.
//
// Los servidores se lanzan DESACOPLADOS de Claude Code: `$.process.spawn` los mataría al recargar el mod o
// al cerrar la sesión. Solo el comando de arranque, que el usuario confirmó, pasa por un shell.
import type { EngineInterface } from 'claude-code'
import { kill as killPosix, launch as launchPosix, openUrl as openUrlPosix, probe as probePosix } from './posix'
import type { KillResult, LaunchRequest, LaunchResult, Platform, ProbeResult, ProbeTarget } from './types'
import { kill as killWin32, launch as launchWin32, openUrl as openUrlWin32, probe as probeWin32 } from './win32'

export type { Platform } from './types'

export function createPlatform(sysname: string): Platform {
  return { sysname, isWindows: sysname === 'Windows_NT' }
}

export function launchProcess($: EngineInterface, platform: Platform, request: LaunchRequest): Promise<LaunchResult> {
  return platform.isWindows ? launchWin32($, request) : launchPosix($, request)
}

/** Estado de los procesos lanzados y propietarios de `ports`; una sola consulta al SO. */
export function probeProcesses($: EngineInterface, platform: Platform, targets: ProbeTarget[], ports: number[]): Promise<ProbeResult> {
  return platform.isWindows ? probeWin32($, targets, ports) : probePosix($, targets, ports)
}

/** Verifica la identidad y mata el árbol completo; nunca toca un proceso que no sea el lanzado. */
export function killProcess($: EngineInterface, platform: Platform, target: ProbeTarget): Promise<KillResult> {
  return platform.isWindows ? killWin32($, target) : killPosix($, target)
}

export function openUrl($: EngineInterface, platform: Platform, url: string): Promise<void> {
  return platform.isWindows ? openUrlWin32($, url) : openUrlPosix($, platform.sysname, url)
}
