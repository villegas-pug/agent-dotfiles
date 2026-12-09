// Aviso discreto de contexto: un toast al cruzar el umbral. Lee un dato que el motor ya tiene (gratis)
// y no muestra cifras continuas: el monitor de tokens es responsabilidad de la statusline.
import type { EngineInterface } from 'claude-code'
import type { Runtime } from './runtime'
import { setIsContextHigh } from './state'

export type AlertState = { isAlerted: boolean }

const REARM_MARGIN = 10

export async function checkContext($: EngineInterface, rt: Runtime, state: AlertState): Promise<void> {
  const threshold = rt.options.alertPercent
  if (threshold <= 0) return
  const percent = (await $.session.usage()).context.percent
  if (percent === undefined) return
  if (percent >= threshold) {
    if (state.isAlerted) return
    state.isAlerted = true
    await setIsContextHigh($, () => true)
    $.ui.toast(`Context ${percent}% — /handoff to save your progress`, { place: 'bar', key: 'session-handoff-context', priority: 'low' })
  } else if (percent < threshold - REARM_MARGIN) {
    // Tras compactar o limpiar el contexto vuelve a avisar en el siguiente cruce.
    state.isAlerted = false
    await setIsContextHigh($, () => false)
  }
}
