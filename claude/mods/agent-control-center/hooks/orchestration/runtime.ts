// Ejecución confirmada (efectos): despliegue, turnos, revisión y seguimiento. Port de runtime.rs.
// Garantías: no se reenvía un turno ambiguo, Idle no es Completed y toda evidencia debe ser nueva.
// Cada operación toma un candado en $.store: dos sesiones no escriben a la vez la misma ejecución.
import type { EngineInterface } from 'claude-code'
import { discoverHarness, nativeResponse, prepareSession, verifySession } from '../adapters/discover'
import { stripTerminal } from '../domain/terminal'
import { herdrCall, herdrRead } from '../herdr/run'
import type { Runtime } from '../runtime'
import { readJson, writeJson } from '../sources/files'
import { runsDir } from '../sources/runs'
import { acquireLock } from '../sources/store'
import { runTool } from '../sources/proc'
import { joinPath, uniqueId } from '../util'
import { gitInfo, gitObjectType, prepareWorktree } from './git'
import { layoutSplit, ownedRects } from './layout'
import type { AgentRecord, AgentSpec, Caller, Context, Identity, Launch, Layout, Plan, RunState } from './model'
import { samePath } from './paths'
import { planRun, type PlanIo } from './plan'
import { acceptError, followUpError, isReady, lineKeys, type Occupant, refreshTurn, resultFromScreen, setStatus, taskPrompt, unmetDependencies, updateReady } from './turns'

export const META_SOURCE = 'plugin:agent-control-center'
export const PROMPT_TIMEOUT = 20_000

/** Error con código estable (`not_ready`, `identity_changed`, `timeout`…). */
export class RunError extends Error {
  constructor(message: string, readonly code = 'error') {
    super(message)
  }
}

const require = (condition: unknown, message: string, code = 'error'): void => {
  if (!condition) throw new RunError(message, code)
}

async function call($: EngineInterface, args: string[], timeoutMs?: number): Promise<Record<string, unknown>> {
  const result = await herdrCall($, args, timeoutMs)
  if (!result.isOk) throw new RunError(result.message, result.code)
  return result.value
}

// --- Persistencia ----------------------------------------------------------------------------------

export async function loadRun($: EngineInterface, dir: string): Promise<RunState> {
  const state = await readJson<RunState>($, joinPath(dir, 'state.json'))
  require(state && state.version === 1 && samePath(state.run, dir), 'Registro de ejecución incompatible.')
  return state as RunState
}

export async function saveRun($: EngineInterface, dir: string, state: RunState): Promise<void> {
  await writeJson($, joinPath(dir, 'state.json'), state)
}

/** Ejecuta `work` con el candado de la ejecución (o del despliegue). */
async function locked<T>($: EngineInterface, name: string, work: () => Promise<T>): Promise<T> {
  const release = await acquireLock($, name, await $.clock.now(), 5 * 60_000)
  require(release, 'Otra sesión está operando esta ejecución; inténtalo en unos segundos.', 'locked')
  try {
    return await work()
  } finally {
    await release?.()
  }
}

// --- Herdr -----------------------------------------------------------------------------------------

export async function occupantOf($: EngineInterface, target: string): Promise<Occupant | null> {
  const result = await herdrCall($, ['agent', 'get', target])
  return result.isOk ? ((result.value['agent'] ?? null) as Occupant | null) : null
}

/** Tipos de agente que Herdr sabe lanzar (`agent start --help`). */
async function agentKinds($: EngineInterface): Promise<string[]> {
  const help = await runTool($, ['herdr', 'agent', 'start', '--help'])
  const text = help?.isOk ? help.stdout : ''
  const at = text.indexOf('[possible values:')
  require(at >= 0, 'Herdr no anuncia los tipos compatibles con el lanzamiento interactivo.')
  const rest = text.slice(at + '[possible values:'.length)
  return rest.slice(0, rest.indexOf(']')).split(',').map(item => item.trim()).filter(Boolean)
}

/** Contexto de planificación desde el panel de esta sesión (origen de los agentes). */
export async function herdrContext($: EngineInterface, rt: Runtime): Promise<Context> {
  require(rt.hostPane, 'Esta sesión no está dentro de Herdr.')
  const status = await herdrCall($, ['status', '--json'])
  const server = status.isOk ? ((status.value['server'] ?? {}) as Record<string, unknown>) : null
  if (server) require(server['running'] === true && server['compatible'] !== false, 'Herdr no tiene un servidor activo y compatible.')
  const pane = (await call($, ['pane', 'get', rt.hostPane as string]))['pane'] as Record<string, unknown> | undefined
  const caller: Caller = {
    pane_id: String(pane?.['pane_id'] ?? ''), tab_id: String(pane?.['tab_id'] ?? ''),
    workspace_id: String(pane?.['workspace_id'] ?? ''), cwd: String(pane?.['cwd'] ?? ''),
  }
  require(caller.pane_id && caller.tab_id && caller.cwd, 'Herdr no devolvió la identidad completa del panel de origen.')
  const layout = ((await call($, ['pane', 'layout', '--pane', caller.pane_id]))['layout'] ?? {}) as Layout
  require(layout.zoomed !== true, 'La pestaña está ampliada. Restablece su distribución antes de configurar paneles.')
  const agents = ((await call($, ['agent', 'list']))['agents'] ?? []) as Record<string, unknown>[]
  const liveNames = agents.map(agent => agent['name'] ?? agent['agent_name']).filter((n): n is string => typeof n === 'string')
  const version = status.isOk ? { client: (status.value['client'] as Record<string, unknown> | undefined)?.['version'], server: server?.['version'] } : {}
  return { herdr: version, caller, layout, herdrKinds: await agentKinds($), liveNames }
}

/** E/S real del planificador. */
export function planIo($: EngineInterface): PlanIo {
  return {
    resolveDir: async path => {
      try {
        const stat = await $.fs.stat(path, { resolve: true })
        return stat.kind === 'dir' ? (stat.realPath ?? path).replace(/\//g, /^[A-Za-z]:/.test(path) ? '\\' : '/') : null
      } catch {
        return null
      }
    },
    gitProbe: cwd => gitInfo($, cwd),
    gitObjectType: (root, object) => gitObjectType($, root, object),
    discover: (harness, cwd) => discoverHarness($, harness, cwd),
    isWindows: true,
  }
}

function identityOf(occupant: Occupant): Identity {
  return { terminal_id: occupant.terminal_id ?? null, native_id: occupant.agent_session?.value ?? null, native_kind: occupant.agent_session?.kind ?? null }
}

/** Confirma que el agente sigue en el mismo panel, terminal, sesión y directorio. */
async function checkedOccupant($: EngineInterface, spec: AgentSpec, record: AgentRecord): Promise<Occupant> {
  const pane = record.pane_id ?? ''
  const named = await occupantOf($, spec.name)
  const target = await occupantOf($, pane)
  require(named && target, 'La identidad del agente no se pudo confirmar.', 'identity_changed')
  const identity = identityOf(target as Occupant)
  const saved = record.identity ?? { terminal_id: null }
  require(
    named?.pane_id === pane && target?.pane_id === pane && target?.agent === spec.harness && samePath(target?.cwd ?? '', record.cwd)
      && identity.terminal_id === saved.terminal_id && (!saved.native_id || identity.native_id === saved.native_id),
    'El agente cambió de panel, sesión, directorio o proceso.',
    'identity_changed',
  )
  return target as Occupant
}

async function occupy($: EngineInterface, callerTab: string, spec: AgentSpec, record: AgentRecord, launch: Launch): Promise<void> {
  const agent = await occupantOf($, spec.name)
  if (!agent) {
    setStatus(record, 'Unknown', 'Inicio sin identidad reconocida; conserva el panel y verifica su estado.')
    return
  }
  const identity = identityOf(agent)
  require(
    agent.pane_id === record.pane_id && agent.tab_id === callerTab && agent.agent === spec.harness && samePath(agent.cwd ?? '', record.cwd) && identity.terminal_id,
    'El arranque no corresponde al panel ni al directorio esperados.',
  )
  if (record.prepared_session) {
    if (!identity.native_id) {
      setStatus(record, 'Waiting', 'Herdr aún no informa la sesión nativa.')
      return
    }
    require(identity.native_id === record.prepared_session, 'Herdr detectó otra sesión nativa.')
  }
  if (record.identity) await checkedOccupant($, spec, record)
  else record.identity = identity
  updateReady(record, agent)
  if (isReady(agent.agent_status)) await verifySession($, spec.harness, launch, record.cwd, identity.native_id ?? null)
}

async function screenExcerpt($: EngineInterface, pane: string, source: 'visible' | 'recent-unwrapped'): Promise<string> {
  const read = await herdrRead($, pane, source, 180)
  if (!read.isOk) throw new RunError(read.message, read.code)
  return stripTerminal(read.value)
}

async function observedResponse($: EngineInterface, spec: AgentSpec, record: AgentRecord): Promise<{ text: string; isNative: boolean }> {
  const turn = record.turn
  if (!turn) return { text: '', isNative: false }
  const native = await nativeResponse($, spec.harness, record.cwd, record.identity?.native_id ?? null, turn.marker)
  if (native !== null) return { text: native, isNative: true }
  return { text: await resultFromScreen(await screenExcerpt($, record.pane_id ?? '', 'recent-unwrapped'), turn), isNative: false }
}

/** Relee el estado de un agente (sin esperar) y actualiza su registro. */
async function refresh($: EngineInterface, state: RunState, spec: AgentSpec, record: AgentRecord): Promise<void> {
  if (!record.pane_id || record.status === 'Failed' || record.status === 'Completed') return
  const launch = state.plan.launch[spec.name] ?? { args: [], checkpoints: [] }
  if (!record.identity) return occupy($, state.plan.caller.tab_id, spec, record, launch)
  const current = await checkedOccupant($, spec, record)
  if (!record.turn) {
    if (isReady(current.agent_status)) await verifySession($, spec.harness, launch, record.cwd, record.identity.native_id ?? null)
    updateReady(record, current)
    return
  }
  const response = isReady(current.agent_status) ? await observedResponse($, spec, record) : null
  refreshTurn(spec, record, current, response)
}

// --- Despliegue ------------------------------------------------------------------------------------

/** Marca el panel en Herdr como del mod (solo metadatos visuales). */
async function stamp($: EngineInterface, pane: string, run: string, name: string): Promise<void> {
  const runToken = `acc_run=${run.split(/[\\/]/).pop()?.slice(0, 60) ?? run}`
  await herdrCall($, ['pane', 'report-metadata', pane, '--source', META_SOURCE, '--token', runToken, '--token', `acc_agent=${name}`, '--token', 'acc_role=agent'])
}

async function startOne($: EngineInterface, dir: string, state: RunState, spec: AgentSpec, owned: Set<string>): Promise<void> {
  const name = spec.name
  const record = state.agents[name] as AgentRecord
  const launch: Launch = structuredClone(state.plan.launch[name] ?? { args: [], checkpoints: [] })
  record.status = 'Waiting'
  record.stage = spec.isolation === 'worktree' ? 'worktree' : 'layout'
  if (spec.isolation === 'worktree') record.expected_worktree = joinPath(dir, 'worktrees', name)
  await saveRun($, dir, state)
  record.cwd = await prepareWorktree($, dir, spec)
  record.stage = 'layout'
  await saveRun($, dir, state)
  const caller = state.plan.caller
  const layout = ((await call($, ['pane', 'layout', '--pane', caller.pane_id]))['layout'] ?? {}) as Layout
  const split = layoutSplit(ownedRects(layout, owned), Boolean(state.plan.allow_compact))
  require(layout.zoomed !== true && split, 'Ya no hay espacio disponible en los paneles de esta ejecución.')
  const pane = ((await call($, ['pane', 'split', split!.pane, '--direction', split!.direction, '--ratio', '0.5', '--cwd', record.cwd, '--no-focus']))['pane'] ?? {}) as Record<string, unknown>
  const paneId = String(pane['pane_id'] ?? '')
  record.stage = 'launch'
  record.pane_id = paneId
  await saveRun($, dir, state)
  require(paneId && !owned.has(paneId) && pane['tab_id'] === caller.tab_id && pane['workspace_id'] === caller.workspace_id, 'Herdr devolvió un panel fuera del destino acordado.')
  owned.add(paneId)
  await call($, ['pane', 'rename', paneId, name])
  await stamp($, paneId, state.run, name)
  const prepared = await prepareSession($, spec, launch, record.cwd)
  if (prepared) {
    record.prepared_session = prepared
    state.plan.launch[name] = launch
    await saveRun($, dir, state)
  }
  const started = await herdrCall($, ['agent', 'start', name, '--kind', spec.harness, '--pane', paneId, '--timeout', '30000', '--', ...launch.args], 38_000)
  if (!started.isOk) {
    if (started.code !== 'agent_not_ready' && started.code !== 'timeout') throw new RunError(started.message, started.code)
    record.launch_warning = started.code
  }
  await occupy($, caller.tab_id, spec, record, launch)
}

/** Revalida y lanza una configuración confirmada; exige el mismo token. Devuelve el directorio. */
export async function startRun($: EngineInterface, rt: Runtime, configuration: unknown, token: string): Promise<{ dir: string; state: RunState }> {
  return locked($, 'deploy', async () => {
    const context = await herdrContext($, rt)
    const plan: Plan = await planRun(configuration, context, planIo($))
    require(token === plan.confirmation, 'El plan cambió. Revisa el resumen nuevo y vuelve a confirmarlo.')
    const dir = joinPath(runsDir(rt.root), `run-${await $.clock.now()}-${uniqueId(6)}`)
    const agents: Record<string, AgentRecord> = {}
    for (const spec of plan.agents) {
      agents[spec.name] = { status: 'Waiting', stage: 'pending', pane_id: null, cwd: spec.cwd, checkpoints: [...(plan.launch[spec.name]?.checkpoints ?? [])] }
    }
    const state: RunState = { version: 1, run: dir, socket: rt.socket, owner: 'plugin', plan, paused: false, agents }
    await saveRun($, dir, state)
    const owned = new Set([plan.caller.pane_id])
    for (const spec of plan.agents) {
      try {
        await startOne($, dir, state, spec, owned)
      } catch (error) {
        const code = error instanceof RunError ? error.code : 'error'
        const isUnclear = ['timeout', 'identity_changed', 'herdr_error'].includes(code)
        setStatus(state.agents[spec.name] as AgentRecord, isUnclear ? 'Unknown' : 'Failed', (error as Error).message)
      }
      await saveRun($, dir, state)
    }
    return { dir, state }
  })
}

/** El panel de origen sigue existiendo con la misma pestaña, espacio, directorio y servidor. */
async function checkContext($: EngineInterface, rt: Runtime, state: RunState): Promise<void> {
  require(state.owner === 'plugin', 'Esta ejecución es de la skill: se opera desde su panel.')
  const original = state.plan.caller
  const pane = (await call($, ['pane', 'get', original.pane_id]))['pane'] as Record<string, unknown> | undefined
  require(
    pane?.['pane_id'] === original.pane_id && pane?.['workspace_id'] === original.workspace_id && pane?.['tab_id'] === original.tab_id
      && samePath(String(pane?.['cwd'] ?? ''), original.cwd) && (state.socket ?? null) === rt.socket,
    'Esta ejecución pertenece a otro panel, directorio, pestaña o servidor.',
  )
}

async function dispatch($: EngineInterface, state: RunState, spec: AgentSpec, record: AgentRecord, payload: string): Promise<void> {
  const agent = await checkedOccupant($, spec, record)
  require(isReady(agent.agent_status), 'El agente dejó de estar listo antes del envío.', 'not_ready')
  require(agent.state_change_seq === record.turn?.before_state, 'La actividad del agente cambió antes del envío.', 'not_ready')
  await verifySession($, spec.harness, state.plan.launch[spec.name] ?? { args: [], checkpoints: [] }, record.cwd, record.identity?.native_id ?? null)
  await call($, ['agent', 'prompt', record.pane_id ?? '', payload, '--wait', '--timeout', String(PROMPT_TIMEOUT)], PROMPT_TIMEOUT + 8_000)
}

/** Avanza la ejecución: relee todos y envía turnos a los listos cuyas dependencias están completas. */
export async function advanceRun($: EngineInterface, rt: Runtime, dir: string): Promise<RunState> {
  return locked($, `run:${dir}`, async () => {
    const state = await loadRun($, dir)
    require(!state.paused, 'La ejecución está pausada.')
    await checkContext($, rt, state)
    const queue: [AgentSpec, string][] = []
    for (const spec of state.plan.agents) {
      const record = state.agents[spec.name]
      if (!record) continue
      try {
        await refresh($, state, spec, record)
        if (record.status !== 'Ready' || record.turn) continue
        const unmet = unmetDependencies(state, spec)
        if (unmet.length > 0) {
          setStatus(record, 'Waiting', `Dependencias: ${unmet.join(', ')}`)
          continue
        }
        const occupant = await checkedOccupant($, spec, record)
        const marker = `HERDR-RESULT-${uniqueId(32).toUpperCase()}`
        const payload = taskPrompt(state, spec, record, marker)
        const screen = await screenExcerpt($, record.pane_id ?? '', 'recent-unwrapped')
        record.turn = {
          marker, before_state: occupant.state_change_seq ?? null, before_completion: occupant.completion_seq ?? null,
          activity: false, before_lines: await lineKeys(screen),
        }
        record.stage = 'dispatch'
        setStatus(record, 'Waiting', 'Envío en curso.')
        queue.push([spec, payload])
      } catch (error) {
        setStatus(record, 'Unknown', (error as Error).message)
      }
    }
    // Se guarda el turno antes de enviar: si el envío queda a medias, nunca se reenvía.
    await saveRun($, dir, state)
    const results = await Promise.all(queue.map(async ([spec, payload]) => {
      try {
        await dispatch($, state, spec, state.agents[spec.name] as AgentRecord, payload)
        return null
      } catch (error) {
        return error as RunError
      }
    }))
    queue.forEach(([spec], i) => {
      const record = state.agents[spec.name] as AgentRecord
      const error = results[i]
      if (error?.code === 'not_ready') {
        record.turn = null
        setStatus(record, 'Waiting', error.message)
      } else if (error) {
        record.dispatch_warning = error.code ?? 'error'
      } else if (record.turn) {
        record.turn.activity = true
      }
    })
    for (const [spec] of queue) {
      const record = state.agents[spec.name] as AgentRecord
      if (!record.turn) continue
      try {
        await refresh($, state, spec, record)
      } catch (error) {
        setStatus(record, 'Unknown', (error as Error).message)
      }
    }
    await saveRun($, dir, state)
    return state
  })
}

/** Salida del agente: pantalla reciente y, si el arnés la expone, la respuesta nativa del turno. */
export async function readAgentOutput($: EngineInterface, dir: string, agent: string): Promise<{ text: string; native: string | null }> {
  const state = await loadRun($, dir)
  const spec = state.plan.agents.find(item => item.name === agent)
  const record = state.agents[agent]
  require(spec && record?.pane_id, 'El agente no tiene un panel confirmado.')
  if (record!.identity) await checkedOccupant($, spec!, record!)
  const text = await screenExcerpt($, record!.pane_id as string, 'recent-unwrapped')
  const response = record!.turn && record!.identity ? await observedResponse($, spec!, record!) : null
  return { text, native: response?.isNative ? response.text : null }
}

export type AgentCommand =
  | { kind: 'verify'; evidence: string }
  | { kind: 'accept'; evidence: string; summary: string }
  | { kind: 'followUp'; task: string }

/** Acciones sobre un agente listo: verificar la configuración nativa, aceptar o pedir un seguimiento. */
export async function agentAction($: EngineInterface, rt: Runtime, dir: string, agent: string, command: AgentCommand): Promise<RunState> {
  return locked($, `run:${dir}`, async () => {
    const state = await loadRun($, dir)
    require(!state.paused, 'La ejecución está pausada.')
    await checkContext($, rt, state)
    const spec = state.plan.agents.find(item => item.name === agent)
    const record = state.agents[agent]
    require(spec && record?.pane_id, 'El agente no tiene un panel confirmado.')
    const occupant = await checkedOccupant($, spec!, record!)
    require(isReady(occupant.agent_status), 'El agente no está listo; comprueba su panel.')
    const rec = record as AgentRecord
    if (command.kind === 'verify') {
      require(rec.checkpoints.length > 0 && !rec.turn, 'No hay configuración nativa pendiente.')
      require(command.evidence.trim(), 'evidence debe ser texto no vacío.')
      rec.verified_by_user = command.evidence.trim().slice(0, 1000)
      updateReady(rec, occupant)
    } else if (command.kind === 'accept') {
      const response = rec.turn ? await observedResponse($, spec!, rec) : { text: '', isNative: false }
      const error = acceptError({
        record: rec, prompt: rec.turn ? taskPrompt(state, spec!, rec, rec.turn.marker) : '', response: response.text,
        isNative: response.isNative, hasCompletionChanged: occupant.completion_seq !== undefined && occupant.completion_seq !== rec.turn?.before_completion,
        evidence: command.evidence, summary: command.summary,
      })
      require(!error, error ?? '')
      rec.summary = command.summary.trim()
      rec.evidence = command.evidence.trim().slice(0, 1000)
      setStatus(rec, 'Completed')
    } else {
      const error = followUpError(state, agent)
      require(!error, error ?? '')
      require(command.task.trim(), 'task debe ser texto no vacío.')
      rec.follow_up = command.task
      rec.turn = null
      rec.summary = null
      rec.evidence = null
      rec.dispatch_warning = null
      updateReady(rec, occupant)
    }
    await saveRun($, dir, state)
    return state
  })
}

/** Pausa o reanuda la ejecución (una pausada no envía turnos ni acepta). */
export async function setPaused($: EngineInterface, dir: string, isPaused: boolean): Promise<RunState> {
  return locked($, `run:${dir}`, async () => {
    const state = await loadRun($, dir)
    require(state.owner === 'plugin', 'Esta ejecución es de la skill: se opera desde su panel.')
    state.paused = isPaused
    await saveRun($, dir, state)
    return state
  })
}
