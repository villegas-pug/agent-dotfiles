// Validación de la configuración de Delegate (puro): campos, nombres, dependencias y conflictos.
// Port de plan.rs/spec.rs: mismas reglas y mensajes.
import { cleanText } from '../domain/terminal'
import { type AgentSpec, MODES, PERMISSIONS } from './model'
import { isAbsolute, isWithin, join, relativeTo } from './paths'

export const AGENT_FIELDS = [
  'name', 'harness', 'mode', 'permission', 'model', 'effort', 'native_agent', 'cwd', 'task', 'scope', 'depends_on',
  'isolation', 'strict_read_only', 'allow_plan_approximation', 'allow_unknown_auth', 'confirm_bypass', 'deliverable',
] as const
export const PLAN_FIELDS = ['agents', 'objective', 'strategy', 'allow_compact', 'ack_dirty_baseline'] as const

/** Error de validación con mensaje para el usuario. */
export class SpecError extends Error {}

const fail = (message: string): never => {
  throw new SpecError(message)
}

/** Patrón de nombres de Herdr `[a-z][a-z0-9_-]{0,31}`. */
export function validName(name: string): boolean {
  return /^[a-z][a-z0-9_-]{0,31}$/.test(name)
}

/** Identificadores conservables en argumentos (modelos, alias, agentes nativos). */
export function validIdentifier(value: string, max: number): boolean {
  return value.length <= max && /^[A-Za-z0-9_.:/\-[\]]*$/.test(value)
}

export type Raw = Record<string, unknown>

export function boolean(data: Raw, key: string, fallback: boolean): boolean {
  const value = data[key]
  if (value === undefined) return fallback
  if (typeof value === 'boolean') return value
  return fail(`${key} debe ser true o false.`)
}

export function textField(data: Raw, key: string, fallback: string): string {
  const value = data[key]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') return fail(`${key} debe ser texto.`)
  const clean = cleanText(value, key, false)
  return clean.isOk ? clean.value : fail(clean.message)
}

export function strings(data: Raw, key: string): string[] {
  const value = data[key]
  if (value === undefined) return []
  if (!Array.isArray(value)) return fail(`${key} debe ser una lista de textos no vacíos.`)
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) fail(`${key} debe ser una lista de textos no vacíos.`)
    if (!out.includes(item as string)) out.push(item as string)
  }
  return out
}

export function choice(data: Raw, key: string, fallback: string, values: readonly string[]): string {
  const raw = data[key]
  const value = raw === undefined ? fallback : typeof raw === 'string' ? raw : ''
  return values.includes(value) ? value : fail(`${key} debe ser uno de: ${values.join(', ')}.`)
}

/**
 * Normaliza un agente. `resolveDir` devuelve la ruta real de un directorio existente (o null);
 * se resuelve antes con $.fs para que esta función sea pura.
 */
export function normalizeAgent(raw: unknown, index: number, defaultCwd: string, objective: string, known: readonly string[], resolveDir: (path: string) => string | null): AgentSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`El agente ${index} contiene campos inválidos.`)
  const data = raw as Raw
  if (Object.keys(data).some(key => !(AGENT_FIELDS as readonly string[]).includes(key))) fail(`El agente ${index} contiene campos inválidos.`)
  const rawName = data['name']
  const name = typeof rawName === 'string' && rawName ? textField(data, 'name', '') : `agent-${String(index).padStart(2, '0')}`
  if (!validName(name)) fail(`Nombre inválido: ${JSON.stringify(name)}. Usa el patrón de nombres de Herdr.`)
  const task = textField(data, 'task', '')
  if (!task.trim() && !objective.trim()) fail(`${name}: indica la tarea o un objetivo común.`)
  const cwdText = textField(data, 'cwd', defaultCwd)
  if (!cwdText.trim()) fail('cwd debe ser texto no vacío.')
  if (!isAbsolute(cwdText)) fail(`${name}: cwd debe ser una ruta absoluta.`)
  const cwd = resolveDir(cwdText) ?? fail(`${name}: el directorio de trabajo no existe.`)
  const scope: string[] = []
  for (const entry of strings(data, 'scope')) {
    const joined = join(cwd, entry)
    const relative = relativeTo(joined, cwd)
    if (isAbsolute(entry) || entry.startsWith('/') || entry.startsWith('\\') || relative === null) {
      fail(`${name}: scope debe contener rutas relativas dentro de cwd.`)
    }
    scope.push(relative || '.')
  }
  const mode = choice(data, 'mode', 'Plan', MODES)
  const strict = boolean(data, 'strict_read_only', mode === 'Plan')
  if (strict && mode !== 'Plan') fail(`${name}: solo lectura estricta requiere Plan.`)
  const approximation = boolean(data, 'allow_plan_approximation', false)
  if (mode === 'Plan' && !strict && !approximation) fail(`${name}: confirma explícitamente las limitaciones del Plan nativo.`)
  const permission = choice(data, 'permission', 'Default', PERMISSIONS)
  const confirmBypass = boolean(data, 'confirm_bypass', false)
  if (permission === 'Bypass' && (mode === 'Plan' || !confirmBypass)) {
    fail(`${name}: Bypass requiere autorización separada y no es compatible con Plan.`)
  }
  return {
    harness: choice(data, 'harness', '', known),
    name,
    mode,
    permission,
    model: textField(data, 'model', ''),
    effort: textField(data, 'effort', ''),
    native_agent: textField(data, 'native_agent', ''),
    cwd,
    task,
    scope,
    depends_on: strings(data, 'depends_on'),
    isolation: choice(data, 'isolation', 'shared', ['shared', 'worktree']),
    strict_read_only: strict,
    allow_plan_approximation: approximation,
    allow_unknown_auth: boolean(data, 'allow_unknown_auth', false),
    confirm_bypass: confirmBypass,
    deliverable: textField(data, 'deliverable', ''),
    git: null,
  }
}

/** Ancestros de cada agente; detecta ciclos, nombres repetidos y dependencias inexistentes. */
export function graph(agents: readonly AgentSpec[]): Map<string, Set<string>> {
  const byName = new Map(agents.map(agent => [agent.name, agent]))
  if (byName.size !== agents.length) fail('Los nombres de los agentes deben ser únicos.')
  const ancestry = new Map<string, Set<string>>()
  const visit = (name: string, visiting: string[]): Set<string> => {
    if (visiting.includes(name)) fail(`Hay una dependencia circular que incluye ${name}.`)
    const spec = byName.get(name) ?? fail(`Dependencia inexistente: ${name}.`)
    const found = ancestry.get(name)
    if (found) return found
    const ancestors = new Set(spec.depends_on)
    for (const parent of spec.depends_on) for (const item of visit(parent, [...visiting, name])) ancestors.add(item)
    ancestry.set(name, ancestors)
    return ancestors
  }
  for (const name of [...byName.keys()].sort()) visit(name, [])
  return ancestry
}

const overlaps = (left: string, right: string) => isWithin(left, right) || isWithin(right, left)

/** Dos agentes sin relación pueden trabajar a la vez si no escriben en el mismo ámbito. */
export function canShareInParallel(left: AgentSpec, right: AgentSpec): boolean {
  const lw = !left.strict_read_only
  const rw = !right.strict_read_only
  if (!(lw || rw) || left.isolation === 'worktree' || right.isolation === 'worktree') return true
  const sameRepo = Boolean(left.git && right.git && left.git.root === right.git.root)
  if (lw && rw && sameRepo) return false
  if (!overlaps(left.cwd, right.cwd)) return true
  if (lw && rw) return false
  const ls = left.scope.length > 0 ? left.scope : ['.']
  const rs = right.scope.length > 0 ? right.scope : ['.']
  return !ls.some(a => rs.some(b => overlaps(join(left.cwd, a), join(right.cwd, b))))
}

export function addSequence(agents: AgentSpec[]): void {
  for (let index = 1; index < agents.length; index++) {
    const previous = agents[index - 1]?.name ?? ''
    const agent = agents[index]
    if (agent && !agent.depends_on.includes(previous)) agent.depends_on.push(previous)
  }
}
