// Ejecución de CLIs de arneses y Git por argv (sin shell), tolerante: null si no arranca.
import type { EngineInterface } from 'claude-code'

export type ToolOutput = { isOk: boolean; exitCode: number; stdout: string; stderr: string }

export const QUERY_TIMEOUT = 12_000

export async function runTool($: EngineInterface, argv: readonly string[], cwd?: string, timeoutMs = QUERY_TIMEOUT, env?: Record<string, string>): Promise<ToolOutput | null> {
  try {
    const run = await $.process.run(argv, { cwd, timeoutMs, env })
    return { isOk: run.exitCode === 0, exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr }
  } catch {
    return null
  }
}

/** JSON de stdout (tolera BOM); null si no es JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^﻿/, '').trim())
  } catch {
    return null
  }
}
