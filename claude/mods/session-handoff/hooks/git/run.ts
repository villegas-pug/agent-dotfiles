// Git de solo lectura, sin shell ni prompts. Copia reducida de gitflow/hooks/git/run.ts:
// los mods se cargan por separado y no deben importarse entre sí (duplicación deliberada y mínima).
// Este mod nunca escribe en el repositorio; la gestión de Git es responsabilidad de GitFlow.
import type { EngineInterface } from 'claude-code'

export type GitOut = { isOk: true; stdout: string } | { isOk: false; stdout: string; message: string }

const ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_LITERAL_PATHSPECS: '1',
  LC_ALL: 'C',
  LANG: 'C',
}

export async function runGit($: EngineInterface, cwd: string, args: readonly string[], timeoutMs = 10_000): Promise<GitOut> {
  try {
    const result = await $.process.run(['git', ...args], { cwd, env: ENV, timeoutMs })
    if (result.exitCode === 0) return { isOk: true, stdout: result.stdout }
    return { isOk: false, stdout: result.stdout, message: (result.stderr || result.stdout).trim().split('\n')[0] ?? 'git failed' }
  } catch (error) {
    return { isOk: false, stdout: '', message: error instanceof Error ? error.message : String(error) }
  }
}
