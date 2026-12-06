// Descubrimiento de capacidades por arnés (efectos) y operaciones nativas de OpenCode.
// Los fallos se anotan; nunca se inventan opciones. Caché en $.store (10 min, invalidada por versión).
import type { EngineInterface } from 'claude-code'
import type { AgentSpec, Launch } from '../orchestration/model'
import { samePath } from '../orchestration/paths'
import { SpecError } from '../orchestration/spec'
import { cached, putCache } from '../sources/store'
import { parseJson, QUERY_TIMEOUT, runTool } from '../sources/proc'
import { hashText } from '../util'
import { consoleAccess, listedValues, openCodeResponse, optionHelp, permissionChoices, PICKERS, quotedAliases, validSession } from './rules'
import { emptyReport, firstSemver, model, type Report } from './types'

const CACHE_TTL = 10 * 60_000

type Obj = Record<string, unknown>
const obj = (value: unknown): Obj => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {})
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)

async function catalogClaude($: EngineInterface, report: Report, cwd: string): Promise<void> {
  const modelHelp = optionHelp(report._help, '--model ')
  if (modelHelp !== null) {
    report.modelInput = 'free'
    report.modelHints = quotedAliases(modelHelp)
  }
  const effortHelp = optionHelp(report._help, '--effort')
  if (effortHelp !== null) report.efforts = listedValues(effortHelp)
  const status = await runTool($, ['claude', 'auth', 'status', '--json'], cwd)
  const logged = obj(parseJson(status?.stdout ?? ''))['loggedIn']
  if (typeof logged === 'boolean') report.auth = logged ? 'authenticated' : 'unauthenticated'
  report.notes.push(report.modelInput === 'free'
    ? 'Modelo por alias o nombre completo (sin catálogo consultable); esfuerzos anunciados por --effort.'
    : 'Las familias y el esfuerzo efectivos se consultan en /model, sin una lista fija.')
}

async function catalogCodex($: EngineInterface, report: Report, cwd: string): Promise<void> {
  const status = await runTool($, ['codex', 'login', 'status'], cwd)
  const text = `${status?.stdout ?? ''}\n${status?.stderr ?? ''}`.toLowerCase()
  if (text.includes('not logged in')) report.auth = 'unauthenticated'
  else if (status?.isOk && text.includes('logged in')) report.auth = 'authenticated'
  // `codex debug models` (JSON): `app-server` por stdin cierra antes de responder `model/list`.
  const catalog = await runTool($, ['codex', 'debug', 'models'], cwd, 20_000)
  const models = arr(obj(parseJson(catalog?.isOk ? catalog.stdout : '')).models)
  if (models.length === 0) {
    report.notes.push('El catálogo de Codex no está disponible; usa el selector nativo o el default.')
    return
  }
  for (const item of models.map(obj)) {
    if (item['visibility'] === 'hide') continue
    const id = str(item['slug'])
    if (!id) continue
    const efforts = arr(item['supported_reasoning_levels']).map(level => str(obj(level)['effort'])).filter((e): e is string => Boolean(e))
    report.models.push(model(id, str(item['display_name']) ?? id, null, efforts, null))
  }
}

async function catalogKimi($: EngineInterface, report: Report, cwd: string): Promise<void> {
  const output = await runTool($, ['kimi', 'provider', 'list', '--json'], cwd)
  if (!output?.isOk) throw new Error('kimi no aceptó la consulta solicitada.')
  const data = obj(parseJson(output.stdout))
  const rawProviders = data['providers']
  const providers = Array.isArray(rawProviders) ? rawProviders.map(str).filter((p): p is string => Boolean(p)) : Object.keys(obj(rawProviders))
  report.providers = providers.map(id => ({ id, label: id, auth: 'unknown' }))
  for (const [alias, raw] of Object.entries(obj(data['models']))) {
    const item = obj(raw)
    const efforts = arr(item['supportEfforts']).map(str).filter((e): e is string => Boolean(e))
    report.models.push(model(alias, str(item['displayName']) ?? alias, str(item['provider']), efforts, null))
  }
  report.notes.push('Alias configurados, con acceso sin confirmar. Ask When Needed permite acciones rutinarias automáticas y no equivale a aprobación manual.')
}

/** Ruta real (para comparar ubicaciones de OpenCode). */
async function realPath($: EngineInterface, path: string): Promise<string> {
  try {
    return (await $.fs.stat(path, { resolve: true })).realPath ?? path
  } catch {
    return path
  }
}

/** API local de OpenCode. Con `isLocated`, exige que la respuesta corresponda a `cwd`. */
export async function openApi($: EngineInterface, cwd: string, path: string, body: unknown, isLocated: boolean): Promise<unknown> {
  const location = await realPath($, cwd)
  const target = isLocated ? `${path}?${encodeURIComponent('location[directory]')}=${encodeURIComponent(location).replace(/%2F/g, '/')}` : path
  const args = ['opencode', 'api', body === undefined ? 'get' : 'post', target]
  if (body !== undefined) args.push('--data', JSON.stringify(body))
  const output = await runTool($, args, cwd)
  if (!output?.isOk) throw new SpecError('opencode no aceptó la consulta solicitada.')
  const reply = obj(parseJson(output.stdout))
  if (isLocated && !samePath(str(obj(reply['location'])['directory']) ?? '', location)) {
    throw new SpecError('OpenCode respondió con un catálogo de otra ubicación.')
  }
  return reply['data']
}

async function catalogOpenCode($: EngineInterface, report: Report, cwd: string): Promise<void> {
  const service = await runTool($, ['opencode', 'service', 'status'], cwd)
  const url = service?.stdout.trim() ?? ''
  if (!service?.isOk || !/^https?:\/\//.test(url)) throw new Error('OpenCode no tiene un servicio activo verificable para consultar.')
  const auth = await runTool($, ['opencode', 'auth', 'list', '--format', 'json'], cwd)
  report._connected = arr(parseJson(auth?.stdout ?? '')).map(obj)
    .filter(item => (Array.isArray(item['connections']) && item['connections'].length > 0) || item['connections'] === true)
    .map(item => str(item['id']))
    .filter((id): id is string => Boolean(id))
  report.providers = arr(await openApi($, cwd, '/api/provider', undefined, true)).map(obj)
    .filter(item => item['activation'] !== 'disabled')
    .map(item => {
      const id = str(item['id']) ?? ''
      return { id, label: str(item['name']) ?? id, auth: report._connected.includes(id) ? 'authenticated' : 'unknown' }
    })
  report.auth = report._connected.length > 0 ? 'authenticated' : 'unknown'
  for (const item of arr(await openApi($, cwd, '/api/model', undefined, true)).map(obj)) {
    if (item['enabled'] !== true || item['status'] === 'deprecated') continue
    const provider = str(item['providerID']) ?? ''
    const key = `${provider}/${str(item['id']) ?? ''}`
    const access = consoleAccess(item)
    const efforts = arr(item['variants']).map(v => str(obj(v)['id'])).filter((e): e is string => Boolean(e))
    report.models.push(model(key, str(item['name']) ?? key, provider, efforts, access))
    if (access === 'free') report._freeModels.push(key)
  }
  const fallback = obj(await openApi($, cwd, '/api/model/default', undefined, true))
  report.defaultModel = str(fallback['providerID']) ? `${str(fallback['providerID'])}/${str(fallback['id']) ?? ''}` : null
  for (const item of arr(await openApi($, cwd, '/api/agent', undefined, true)).map(obj)) {
    const id = str(item['id']) ?? ''
    report._rules[id] = arr(item['permissions'])
    if (item['hidden'] !== true && ['primary', 'all'].includes(str(item['mode']) ?? '')) report.agents.push({ id, label: str(item['name']) ?? id })
  }
  if (report.auth === 'unknown' && report._freeModels.length > 0) report.notes.push('El catálogo gratuito puede funcionar sin una conexión registrada.')
  report.notes.push('Los importes del catálogo no prueban cobertura del plan; el acceso facturable no se clasifica.')
}

/** Descubre versión, ayuda, permisos y catálogo de un arnés en `cwd` (con caché por versión). */
export async function discoverHarness($: EngineInterface, kind: string, cwd: string): Promise<Report> {
  const report = emptyReport(kind)
  const version = await runTool($, [kind, '--version'], cwd)
  if (!version) return report
  report.auth = 'unknown'
  report.version = firstSemver(`${version.stdout} ${version.stderr}`)
  const key = `discovery:${kind}:${hashText(cwd.toLowerCase())}`
  const now = await $.clock.now()
  const hit = await cached<Report>($, key, now, CACHE_TTL)
  if (hit && hit.version === report.version) return hit
  try {
    const help = await runTool($, [kind, '--help'], cwd, QUERY_TIMEOUT)
    if (!help?.isOk || !report.version) throw new Error('No se pudieron verificar las opciones del CLI.')
    report._help = help.stdout
    report.permissions = permissionChoices(kind, help.stdout)
    report.strictReadOnly = kind === 'opencode'
    report.nativePicker = PICKERS[kind] ?? null
    if (kind === 'claude') await catalogClaude($, report, cwd)
    else if (kind === 'codex') await catalogCodex($, report, cwd)
    else if (kind === 'kimi') await catalogKimi($, report, cwd)
    else if (kind === 'opencode') await catalogOpenCode($, report, cwd)
  } catch {
    report.notes.push('El descubrimiento nativo está incompleto; verifica las opciones pendientes en el panel.')
  }
  await putCache($, key, now, report)
  return report
}

// --- Operaciones nativas (solo OpenCode las tiene) -------------------------------------------------

/** Comprueba que la sesión nativa conserva agente, ubicación, reglas y modelo acordados. */
export async function verifySession($: EngineInterface, harness: string, launch: Launch, cwd: string, nativeId: string | null): Promise<void> {
  if (harness !== 'opencode') return
  const id = validSession(nativeId)
  if (!id) throw new SpecError('OpenCode: no hay un ID de sesión válido.')
  const session = obj(await openApi($, cwd, `/api/session/${id}`, undefined, false))
  const isRulesOk = !launch.rules || JSON.stringify(session['permissions']) === JSON.stringify(launch.rules)
  const location = await realPath($, cwd)
  if (session['id'] !== id || session['agent'] !== (launch.agent ?? undefined) || !samePath(str(obj(session['location'])['directory']) ?? '', location) || !isRulesOk) {
    throw new SpecError('OpenCode: la sesión no conserva el agente, la ubicación o las reglas acordadas.')
  }
  const wanted = obj(launch.model)
  const actual = obj(session['model'])
  if (Object.entries(wanted).some(([k, v]) => JSON.stringify(actual[k]) !== JSON.stringify(v))) {
    throw new SpecError('OpenCode: el modelo o variante efectivos no coinciden.')
  }
}

/** Prepara la sesión nativa antes del arranque. Devuelve su ID (y añade `--session` al lanzamiento). */
export async function prepareSession($: EngineInterface, spec: AgentSpec, launch: Launch, cwd: string): Promise<string | null> {
  if (spec.harness !== 'opencode') return null
  const body: Obj = { title: `Herdr / ${spec.name}`, location: { directory: await realPath($, cwd) }, agent: launch.agent }
  if (launch.model) body['model'] = launch.model
  if (launch.rules) body['permissions'] = launch.rules
  const session = obj(await openApi($, cwd, '/api/session', body, false))
  const id = str(session['id']) ?? ''
  await verifySession($, spec.harness, launch, cwd, id)
  launch.args.push('--session', id)
  return id
}

/** Respuesta nativa del turno identificado por `marker`, si el arnés la expone. */
export async function nativeResponse($: EngineInterface, harness: string, cwd: string, nativeId: string | null, marker: string): Promise<string | null> {
  if (harness !== 'opencode') return null
  const id = validSession(nativeId)
  if (!id) return null
  try {
    const messages = arr(await openApi($, cwd, `/api/session/${id}/message?limit=50&order=desc`, undefined, false)).map(obj)
    return openCodeResponse(messages, marker)
  } catch {
    return null
  }
}
