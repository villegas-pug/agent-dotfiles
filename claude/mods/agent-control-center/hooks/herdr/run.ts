// Ejecución de la CLI de Herdr por argv (sin shell), con plazo y errores con código estable.
import type { EngineInterface } from 'claude-code'
import { errorText } from '../util'
import { exceedsCommandLength, failure, resultOf } from './parse'

export const DEFAULT_TIMEOUT = 12_000

export type HerdrResult<T> = { isOk: true; value: T } | { isOk: false; code: string; message: string }

const fail = (code: string, message: string): HerdrResult<never> => ({ isOk: false, code, message })

/** Ejecuta `herdr <args>` y devuelve `.result` ya parseado. */
export async function herdrCall(
  $: EngineInterface,
  args: readonly string[],
  timeoutMs = DEFAULT_TIMEOUT,
): Promise<HerdrResult<Record<string, unknown>>> {
  if (exceedsCommandLength(['herdr', ...args], true)) {
    return fail('too_long', 'El mensaje supera el límite de transporte; reduce el encargo o el contexto.')
  }
  try {
    const run = await $.process.run(['herdr', ...args], { timeoutMs })
    if (run.exitCode !== 0) {
      const { code, message } = failure(args, run.stdout, run.stderr)
      return fail(code, message)
    }
    const value = resultOf(run.stdout)
    return value ? { isOk: true, value } : fail('invalid_response', 'Herdr devolvió una respuesta no estructurada.')
  } catch (error) {
    const text = errorText(error)
    return /time|killed/i.test(text)
      ? fail('timeout', 'Herdr no respondió dentro del plazo.')
      : fail('not_installed', 'No se pudo ejecutar herdr: comprueba que está instalado y en PATH.')
  }
}

/** Texto plano de `agent read` (fuente `recent`, `visible` o `recent-unwrapped`). */
export async function herdrRead(
  $: EngineInterface,
  target: string,
  source: 'recent' | 'visible' | 'recent-unwrapped',
  lines: number,
): Promise<HerdrResult<string>> {
  const args = ['agent', 'read', target, '--source', source, '--lines', String(lines), '--format', 'text']
  try {
    const run = await $.process.run(['herdr', ...args], { timeoutMs: DEFAULT_TIMEOUT })
    if (run.exitCode !== 0) {
      const { code } = failure(args, run.stdout, run.stderr)
      return fail(code === 'herdr_error' ? 'read_failed' : code, 'No se pudo leer el panel.')
    }
    return { isOk: true, value: run.stdout }
  } catch (error) {
    return fail('read_failed', errorText(error))
  }
}
