// Reglas puras por arnés: opciones de permiso anunciadas por `--help`, autenticación efectiva y
// traducción de la configuración a argumentos nativos. Port de adapters/*.rs (sin efectos).
import type { AgentSpec, Launch } from '../orchestration/model'
import { SpecError, validIdentifier } from '../orchestration/spec'
import { emptyLaunch, type Model, type Report, selectModel } from './types'

const fail = (message: string): never => {
  throw new SpecError(message)
}

export const PICKERS: Record<string, string> = {
  claude: 'Usa /model en el panel de Claude; confirma el modelo y esfuerzo de sesión sin fijar un default persistente.',
  codex: 'Usa /model en el panel de Codex y confirma el modelo y esfuerzo de esta sesión.',
  opencode: 'Selecciona modelo y variante en el panel de OpenCode sin guardar un cambio global.',
  kimi: 'Usa /model en el panel de Kimi para confirmar el modelo de la sesión.',
}

// --- Ayuda de la CLI ----------------------------------------------------------------------------

/** Texto de ayuda de una opción, incluidas sus líneas de continuación. */
export function optionHelp(help: string, flag: string): string | null {
  const start = help.indexOf(flag)
  if (start < 0) return null
  const rest = help.slice(start + flag.length)
  const lines = rest.split('\n')
  let end = rest.length
  let offset = lines[0]?.length ?? 0
  for (let i = 1; i < lines.length; i++) {
    if ((lines[i] ?? '').trimStart().startsWith('-')) {
      end = offset
      break
    }
    offset += 1 + (lines[i]?.length ?? 0)
  }
  return rest.slice(0, end)
}

/** Valores entre paréntesis: `(low, medium, high)` o `(choices: "a", "b")`. */
export function listedValues(text: string): string[] {
  const open = text.indexOf('(')
  if (open < 0) return []
  const close = text.indexOf(')', open)
  if (close < 0) return []
  return text.slice(open + 1, close).replace('choices:', '').split(',')
    .map(value => value.trim().replace(/^"+|"+$/g, '').trim())
    .filter(value => value && /^[A-Za-z0-9_-]+$/.test(value))
}

/** Alias entre comillas simples (p. ej. 'opus'). */
export function quotedAliases(text: string): string[] {
  return text.split("'").filter((_, i) => i % 2 === 1).filter(s => s && s.length < 40 && /^[A-Za-z0-9\-_.[\]]+$/.test(s))
}

export function permissionChoices(kind: string, help: string): string[] {
  if (kind === 'claude') {
    const text = optionHelp(help, '--permission-mode')
    if (text === null) return ['Default']
    const modes = listedValues(text)
    const choices = ['Default']
    if (modes.includes('manual')) choices.push('Manual')
    if (modes.includes('auto')) choices.push('Auto')
    if (help.includes('--dangerously-skip-permissions')) choices.push('Bypass')
    return choices
  }
  if (kind === 'codex') {
    if (!help.includes('--sandbox') || !help.includes('--ask-for-approval')) return ['Default']
    const choices = ['Default', 'Manual', 'Auto']
    if (help.includes('--dangerously-bypass-approvals-and-sandbox')) choices.push('Bypass')
    return choices
  }
  return ['Default']
}

// --- Autenticación -------------------------------------------------------------------------------

export function authentication(spec: AgentSpec, report: Report, selected: Model | null): string {
  if (report.kind !== 'opencode') return report.auth
  const fallback = report.models.find(m => m.id === report.defaultModel) ?? null
  const chosen = spec.model ? selected : fallback
  if (chosen?.provider && report._connected.includes(chosen.provider)) return 'authenticated'
  if (chosen && report._freeModels.includes(chosen.id)) return 'not_required'
  return 'unknown'
}

// --- OpenCode ------------------------------------------------------------------------------------

function fnmatch(pattern: string, text: string): boolean {
  const regex = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
  return regex.test(text)
}

/** Reglas de solo lectura: niega todo y conserva las restricciones de las acciones de lectura. */
export function strictRules(agentRules: readonly unknown[]): unknown[] {
  const rules: unknown[] = [{ action: '*', resource: '*', effect: 'deny' }]
  for (const action of ['read', 'glob', 'grep', 'question']) {
    rules.push({ action, resource: '*', effect: 'ask' })
    for (const rule of agentRules as Record<string, unknown>[]) {
      if (fnmatch(String(rule['action'] ?? ''), action)) rules.push({ ...rule, action })
    }
  }
  return rules
}

/** Modelos de la consola de OpenCode con todos los importes en cero. */
export function consoleAccess(item: Record<string, unknown>): 'free' | null {
  if (item['providerID'] !== 'opencode') return null
  const prices = item['cost']
  if (!Array.isArray(prices) || prices.length === 0) return null
  for (const price of prices as Record<string, unknown>[]) {
    const cache = (price['cache'] ?? {}) as Record<string, unknown>
    const amounts = [price['input'], price['output'], cache['read'] ?? 0, cache['write'] ?? 0]
    if (amounts.some(amount => amount !== 0)) return null
  }
  return 'free'
}

/** Respuesta del asistente posterior al mensaje de usuario que contiene `marker` (mensajes en orden desc). */
export function openCodeResponse(messages: readonly Record<string, unknown>[], marker: string): string | null {
  let isMatched = false
  const answers: string[] = []
  for (const message of [...messages].reverse()) {
    if (message['type'] === 'user') {
      if (isMatched) break
      isMatched = String(message['text'] ?? '').includes(marker)
    } else if (message['type'] === 'assistant' && isMatched) {
      for (const part of (Array.isArray(message['content']) ? message['content'] : []) as Record<string, unknown>[]) {
        if (part['type'] === 'text' && typeof part['text'] === 'string' && part['text']) answers.push(part['text'])
      }
    }
  }
  return answers.length > 0 ? answers.join('\n\n') : null
}

export function validSession(id: string | null | undefined): string | null {
  return id && /^ses[A-Za-z0-9_]+$/.test(id) ? id : null
}

// --- Configuración -------------------------------------------------------------------------------

function configureClaude(spec: AgentSpec, report: Report, selected: Model | null): Launch {
  const modes = listedValues(optionHelp(report._help, '--permission-mode') ?? '')
  const launch = emptyLaunch()
  if (selected) launch.args.push('--model', selected.id)
  if (spec.effort) {
    if (!report.efforts.includes(spec.effort)) fail('Claude: esta versión no anuncia ese esfuerzo.')
    launch.args.push('--effort', spec.effort)
  }
  if (spec.mode === 'Plan') {
    if (spec.permission !== 'Default') fail('Claude: Plan ocupa el selector nativo de permisos; elige Default.')
    if (!modes.includes('plan')) fail('Claude: esta versión no anuncia el modo Plan.')
    launch.args.push('--permission-mode', 'plan')
    return launch
  }
  if (spec.permission === 'Bypass') launch.args.push('--dangerously-skip-permissions')
  else if (spec.permission !== 'Default') launch.args.push('--permission-mode', spec.permission.toLowerCase())
  return launch
}

function configureCodex(spec: AgentSpec, report: Report, selected: Model | null): Launch {
  const help = report._help
  const launch = emptyLaunch()
  if (help.includes('--no-alt-screen')) launch.args.push('--no-alt-screen')
  if (selected) {
    if (!help.includes('--model') || !validIdentifier(selected.id, 180)) fail('Codex: no se pudo verificar el argumento del modelo.')
    launch.args.push('--model', selected.id)
  }
  if (spec.effort) launch.args.push('-c', `model_reasoning_effort=${JSON.stringify(spec.effort)}`)
  if (spec.permission === 'Bypass') {
    launch.args.push('--dangerously-bypass-approvals-and-sandbox')
  } else if (spec.permission !== 'Default' || spec.mode === 'Plan') {
    const sandbox = spec.mode === 'Plan' ? 'read-only' : 'workspace-write'
    const approval = sandbox === 'read-only' || spec.permission === 'Auto' ? 'never' : 'on-request'
    if (!help.includes('--sandbox') || !help.includes('--ask-for-approval')) fail('Codex: no se pueden aplicar los permisos solicitados.')
    if (spec.mode === 'Plan' && spec.permission === 'Manual') fail('Codex: Plan usa un sandbox read-only sin escaladas; elige Default o Auto.')
    launch.args.push('--sandbox', sandbox, '--ask-for-approval', approval)
    if (approval === 'on-request' && help.includes('--config')) launch.args.push('-c', 'approvals_reviewer="user"')
  }
  if (spec.mode === 'Plan') launch.checkpoints.push('Activa /plan en el panel y comprueba el sandbox y la política en /status.')
  return launch
}

function configureKimi(spec: AgentSpec, report: Report, selected: Model | null): Launch {
  const launch = emptyLaunch()
  if (selected) {
    if (!report._help.includes('--model') || !validIdentifier(selected.id, 180)) fail('Kimi: el alias no es compatible con este CLI.')
    launch.args.push('--model', selected.id)
  }
  if (spec.mode === 'Plan') {
    if (!report._help.includes('--plan')) fail('Kimi: esta versión no admite --plan.')
    launch.args.push('--plan')
  }
  if (spec.effort) launch.checkpoints.push(`Establece y verifica en el panel el esfuerzo ${spec.effort} antes del encargo.`)
  return launch
}

function configureOpenCode(spec: AgentSpec, report: Report, selected: Model | null): Launch {
  const agent = spec.native_agent || (spec.mode === 'Plan' ? 'plan' : 'build')
  if (!report._help.includes('--session') || !report.agents.some(a => a.id === agent)) {
    fail('OpenCode: no se pudo verificar el arranque de una sesión identificable con ese agente.')
  }
  if (spec.mode === 'Plan' && agent !== 'plan' && !spec.strict_read_only) fail('OpenCode: el agente personalizado en Plan requiere solo lectura estricta.')
  if (spec.strict_read_only && spec.model === 'native') fail('OpenCode: para solo lectura elige un modelo verificable o el default.')
  let chosen = selected
  if (!spec.model) {
    chosen = report.models.find(m => m.id === report.defaultModel) ?? null
    if (!chosen) fail('OpenCode: no se pudo verificar el modelo predeterminado de la ubicación.')
  }
  let nativeModel: Record<string, unknown> | null = null
  if (chosen) {
    const provider = chosen.provider ?? ''
    const id = chosen.id.startsWith(`${provider}/`) ? chosen.id.slice(provider.length + 1) : chosen.id
    nativeModel = { id, providerID: provider }
    if (spec.effort) nativeModel['variant'] = spec.effort
  }
  return {
    args: [],
    model: nativeModel,
    agent,
    rules: spec.strict_read_only ? strictRules(report._rules[agent] ?? []) : null,
    checkpoints: [],
  }
}

/** Valida la configuración contra lo descubierto y devuelve el lanzamiento nativo. */
export function resolveLaunch(spec: AgentSpec, report: Report): Launch {
  const kind = report.kind
  if (!report.version || !report.permissions.includes(spec.permission)) fail(`${kind}: versión o política de permisos sin verificar.`)
  if (spec.strict_read_only && !report.strictReadOnly) fail(`${kind}: solo lectura estricta no verificada; cambia de arnés o edita el requisito.`)
  const selected = selectModel(kind, spec, report)
  const auth = authentication(spec, report, selected)
  if (!['authenticated', 'not_required'].includes(auth) && !(auth === 'unknown' && spec.allow_unknown_auth)) {
    fail(`${kind}: autenticación ${auth}; se requiere resolverla antes del lanzamiento.`)
  }
  const launch = kind === 'claude'
    ? configureClaude(spec, report, selected)
    : kind === 'codex'
      ? configureCodex(spec, report, selected)
      : kind === 'kimi'
        ? configureKimi(spec, report, selected)
        : kind === 'opencode'
          ? configureOpenCode(spec, report, selected)
          : fail('Arnés desconocido.')
  if (spec.model === 'native' && report.nativePicker) launch.checkpoints.push(report.nativePicker)
  return launch
}
