// Orquestación pura portada de plan.rs, runtime.rs y adapters/*.rs: validación, estrategia, layout,
// token de confirmación, adaptadores y máquina de turnos.
import { expect, test } from 'claude-code/testing'
import { listedValues, openCodeResponse, permissionChoices, quotedAliases, resolveLaunch, strictRules } from '../hooks/adapters/rules'
import { emptyReport, firstSemver, type Report } from '../hooks/adapters/types'
import { capacity } from '../hooks/orchestration/layout'
import type { AgentRecord, Context, GitInfo, RunState } from '../hooks/orchestration/model'
import { isWithin, join, relativeTo, samePath } from '../hooks/orchestration/paths'
import { planRun, type PlanIo } from '../hooks/orchestration/plan'
import { validName } from '../hooks/orchestration/spec'
import { acceptError, followUpError, lineKeys, refreshTurn, resultFromScreen, taskPrompt, updateReady } from '../hooks/orchestration/turns'

const CWD = 'C:\\repo'

const CONTEXT: Context = {
  herdr: { client: 'test' },
  caller: { pane_id: 'caller', workspace_id: 'w', tab_id: 't', cwd: CWD },
  layout: { panes: [{ pane_id: 'caller', rect: { width: 160, height: 52 } }, { pane_id: 'foreign', rect: { width: 250, height: 50 } }] },
  herdrKinds: ['claude', 'codex', 'opencode', 'kimi'],
  liveNames: [],
}

function report(kind = 'codex'): Report {
  return {
    ...emptyReport(kind), auth: 'authenticated', version: '1.0.0', permissions: ['Default', 'Manual', 'Auto', 'Bypass'],
    strictReadOnly: true, _help: '--sandbox --ask-for-approval --model --config',
  }
}

function io(git: (cwd: string) => GitInfo | null = () => null, dirs: string[] = [CWD, `${CWD}\\front`, `${CWD}\\back`]): PlanIo {
  return {
    resolveDir: async path => (dirs.some(dir => samePath(dir, path)) ? path : null),
    gitProbe: async cwd => git(cwd),
    gitObjectType: async () => 'tree',
    discover: async harness => report(harness),
    isWindows: true,
  }
}

const agent = (name: string, extra: Record<string, unknown> = {}) => ({ harness: 'codex', name, task: `Encargo ${name}\nSegunda línea.`, ...extra })

async function message(work: Promise<unknown>): Promise<string> {
  try {
    await work
    return 'ok'
  } catch (error) {
    return (error as Error).message
  }
}

test('rutas: contención, unión y comparación sin distinguir mayúsculas en Windows', () => {
  expect(isWithin('C:\\Repo\\src\\a.ts', 'c:/repo')).toBe(true)
  expect(isWithin('C:\\repo2', 'C:\\repo')).toBe(false)
  expect(relativeTo(join('C:\\repo', 'src/../lib'), 'C:\\repo')).toBe('lib')
  expect(relativeTo(join('C:\\repo', '../other'), 'C:\\repo')).toBe(null)
  expect(samePath('C:\\repo\\', 'c:/REPO')).toBe(true)
  expect(validName('backend-dev')).toBe(true)
  expect(validName('Backend')).toBe(false)
  expect(validName('a'.repeat(33))).toBe(false)
})

test('plan: dos lectores en paralelo y layout aislado', async () => {
  const plan = await planRun({ agents: [agent('first'), agent('second')] }, CONTEXT, io())
  expect(plan.strategy).toBe('Parallel')
  expect(Object.keys(plan.geometry ?? {})).toEqual(['caller'])
  expect(capacity({ panes: [{ pane_id: 'foreign', rect: { width: 250, height: 50 } }] }, 'caller', false)).toBe(0)
  expect(plan.confirmation?.length).toBe(64)
  const again = await planRun({ agents: [agent('first'), agent('second')] }, CONTEXT, io())
  expect(again.confirmation).toBe(plan.confirmation)
  const edited = await planRun({ agents: [agent('first'), agent('second', { task: 'Otro encargo' })] }, CONTEXT, io())
  expect(edited.confirmation === plan.confirmation).toBe(false)
})

test('plan: los conflictos se serializan o se rechazan', async () => {
  const agents = [agent('first', { mode: 'Build' }), agent('second')]
  expect((await planRun({ agents }, CONTEXT, io())).agents[1]?.depends_on).toEqual(['first'])
  expect(await message(planRun({ agents, strategy: 'Parallel' }, CONTEXT, io()))).toContain('comparten')
  const scoped = [agent('first', { mode: 'Build', scope: ['back'] }), agent('second', { scope: ['front'] })]
  expect((await planRun({ agents: scoped }, CONTEXT, io())).strategy).toBe('Parallel')
})

test('plan: dos escritores en subdirectorios del mismo repositorio van en secuencia', async () => {
  const git = () => ({ root: CWD, head: 'abc', dirty: false })
  const agents = [agent('first', { mode: 'Build', cwd: `${CWD}\\front` }), agent('second', { mode: 'Build', cwd: `${CWD}\\back` })]
  expect((await planRun({ agents }, CONTEXT, io(git))).strategy).toBe('Sequential')
})

test('plan: dependencias, pipeline y ciclos', async () => {
  const first = agent('first', { deliverable: 'informe' })
  const second = agent('second', { deliverable: 'revisión' })
  expect((await planRun({ agents: [first, second], strategy: 'Pipeline' }, CONTEXT, io())).agents[1]?.depends_on).toEqual(['first'])
  const dependent = { ...first, depends_on: ['second'] }
  expect((await planRun({ agents: [second, dependent], strategy: 'Collaborative' }, CONTEXT, io())).strategy).toBe('Collaborative')
  expect(await message(planRun({ agents: [dependent, { ...second, depends_on: ['first'] }] }, CONTEXT, io()))).toContain('circular')
  expect(await message(planRun({ agents: [first, agent('second')], strategy: 'Pipeline' }, CONTEXT, io()))).toContain('entregable')
})

test('plan: worktree con cambios locales exige confirmar la base', async () => {
  const git = () => ({ root: CWD, head: 'abc', dirty: true })
  const agents = [agent('first', { isolation: 'worktree' })]
  expect(await message(planRun({ agents }, CONTEXT, io(git)))).toContain('cambios locales')
  expect((await planRun({ agents, ack_dirty_baseline: true }, CONTEXT, io(git))).agents[0]?.git?.dirty).toBe(true)
})

test('plan: Bypass, ámbito, nombres repetidos y aproximación del Plan', async () => {
  expect(await message(planRun({ agents: [agent('first', { mode: 'Build', permission: 'Bypass' })] }, CONTEXT, io()))).toContain('Bypass')
  expect(await message(planRun({ agents: [agent('first', { mode: 'Plan', permission: 'Bypass', confirm_bypass: true })] }, CONTEXT, io()))).toContain('Bypass')
  const bypass = await planRun({ agents: [agent('first', { mode: 'Build', permission: 'Bypass', confirm_bypass: true })] }, CONTEXT, io())
  expect(bypass.launch['first']?.args.includes('--dangerously-bypass-approvals-and-sandbox')).toBe(true)
  expect(await message(planRun({ agents: [agent('first', { scope: ['../fuera'] })] }, CONTEXT, io()))).toContain('scope')
  expect(await message(planRun({ agents: [agent('first'), agent('first', { task: 'otro' })] }, CONTEXT, io()))).toContain('únicos')
  expect(await message(planRun({ agents: [agent('first', { strict_read_only: false })] }, CONTEXT, io()))).toContain('limitaciones')
  expect(await message(planRun({ agents: [agent('first', { cwd: 'relativo' })] }, CONTEXT, io()))).toContain('absoluta')
  expect(await message(planRun({ agents: [agent('first', { extra: 1 })] }, CONTEXT, io()))).toContain('inválidos')
  expect(await message(planRun({ agents: [agent('first')] }, { ...CONTEXT, liveNames: ['first'] }, io()))).toContain('activo')
})

test('adaptadores: Codex en Plan usa sandbox read-only y pide /plan', async () => {
  const plan = await planRun({ agents: [agent('first')] }, CONTEXT, io())
  const launch = plan.launch['first']!
  expect(launch.args).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'never'])
  expect(launch.checkpoints.length).toBe(1)
})

test('adaptadores: Claude Plan exige Default y el modo anunciado', () => {
  const help = '  --permission-mode <mode>  Permission mode (choices: "acceptEdits", "auto", "manual", "plan")\n  --effort <level>  Effort (low, medium, high)\n  --model <model>  Alias like \'opus\' or \'sonnet\'\n  --dangerously-skip-permissions  Bypass'
  expect(permissionChoices('claude', help)).toEqual(['Default', 'Manual', 'Auto', 'Bypass'])
  expect(listedValues('(low, medium, high)')).toEqual(['low', 'medium', 'high'])
  expect(quotedAliases("Alias like 'opus' or 'sonnet'")).toEqual(['opus', 'sonnet'])
  const base = { ...report('claude'), _help: help, efforts: ['low', 'medium', 'high'], modelInput: 'free' as const }
  const spec = { name: 'a', harness: 'claude', mode: 'Plan', permission: 'Default', model: 'opus', effort: 'high', native_agent: '', cwd: CWD, task: 't', scope: [], depends_on: [], isolation: 'shared', strict_read_only: true, allow_plan_approximation: false, allow_unknown_auth: false, confirm_bypass: false, deliverable: '' }
  expect(resolveLaunch(spec, base).args).toEqual(['--model', 'opus', '--effort', 'high', '--permission-mode', 'plan'])
  let error = ''
  try {
    resolveLaunch({ ...spec, permission: 'Auto' }, base)
  } catch (e) {
    error = (e as Error).message
  }
  expect(error).toContain('Default')
  expect(firstSemver('2.1.337 (Claude Code)')).toBe('2.1.337')
  expect(firstSemver('codex-cli 0.173.0')).toBe('0.173.0')
  expect(firstSemver('opencode v2.4.5')).toBe('2.4.5')
  expect(firstSemver('no version')).toBe(null)
})

test('adaptadores: OpenCode reglas estrictas y respuesta por marcador', () => {
  const rules = strictRules([{ action: 'read*', resource: '*.env', effect: 'deny' }])
  expect(rules[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
  expect(rules).toContainEqual({ action: 'read', resource: '*.env', effect: 'deny' })
  const messages = [
    { type: 'assistant', content: [{ type: 'text', text: 'respuesta nueva' }] },
    { type: 'user', text: 'encargo HERDR-RESULT-X' },
    { type: 'assistant', content: [{ type: 'text', text: 'vieja' }] },
    { type: 'user', text: 'anterior' },
  ]
  expect(openCodeResponse(messages, 'HERDR-RESULT-X')).toBe('respuesta nueva')
  expect(openCodeResponse(messages, 'OTRO')).toBe(null)
})

function runState(record: Partial<AgentRecord> = {}): RunState {
  return {
    version: 1, run: '/state/runs/run-1', socket: null, owner: 'plugin', paused: false,
    plan: {
      objective: '', strategy: 'Parallel', caller: CONTEXT.caller, herdr: {}, launch: { 'agent-01': { args: [], checkpoints: [] } },
      agents: [{ name: 'agent-01', harness: 'codex', mode: 'Plan', permission: 'Default', model: '', effort: '', native_agent: '', cwd: CWD, task: 'Analiza un archivo.', scope: [], depends_on: [], isolation: 'shared', strict_read_only: true, allow_plan_approximation: false, allow_unknown_auth: false, confirm_bypass: false, deliverable: '' }],
    },
    agents: { 'agent-01': { status: 'Ready', stage: 'ready', pane_id: 'p1', cwd: CWD, checkpoints: [], identity: { terminal_id: 'term' }, ...record } },
  }
}

test('turnos: el encargo lleva el marcador y las salvaguardas', () => {
  const state = runState()
  const prompt = taskPrompt(state, state.plan.agents[0]!, state.agents['agent-01']!, 'HERDR-RESULT-X')
  expect(prompt.endsWith('HERDR-RESULT-X')).toBe(true)
  expect(prompt).toContain('No escribas archivos')
  expect(prompt).toContain('No hagas commits')
})

test('turnos: listo no es completado y la evidencia debe ser nueva', async () => {
  const turn = { marker: 'HERDR-RESULT-X', before_state: 1, before_completion: 1, activity: false, before_lines: await lineKeys('old') }
  expect(await resultFromScreen('old\nnew\n', turn)).toBe('new')
  const state = runState({ turn })
  const record = state.agents['agent-01']!
  const spec = state.plan.agents[0]!
  refreshTurn(spec, record, { agent_status: 'idle', completion_seq: 2 }, { text: 'La revisión concluyó con evidencia documentada.\nHERDR-RESULT-X', isNative: false })
  expect(record.status).toBe('Reviewing')
  const prompt = taskPrompt(state, spec, record, turn.marker)
  const base = { record, prompt, response: 'La revisión concluyó con evidencia documentada.', isNative: false, hasCompletionChanged: true, summary: 'ok' }
  expect(acceptError({ ...base, evidence: 'Analiza un archivo.' })).toContain('fragmento nuevo')
  expect(acceptError({ ...base, evidence: 'corto' })).toContain('fragmento nuevo')
  expect(acceptError({ ...base, evidence: 'concluyó con evidencia documentada' })).toBe(null)
})

test('turnos: sin actividad ni marcador la entrega queda Unknown (nunca se reenvía)', () => {
  const state = runState({ turn: { marker: 'M', before_state: 1, before_completion: 1, activity: false, before_lines: [] } })
  const record = state.agents['agent-01']!
  refreshTurn(state.plan.agents[0]!, record, { agent_status: 'idle', completion_seq: 1 }, { text: '', isNative: false })
  expect(record.status).toBe('Unknown')
  expect(followUpError(state, 'agent-01')).toContain('reconcilia')
})

test('turnos: la comprobación nativa pendiente impide el envío', () => {
  const state = runState({ checkpoints: ['Revisa el modelo.'] })
  const record = state.agents['agent-01']!
  updateReady(record, { agent_status: 'idle' })
  expect(record.stage).toBe('native_check')
  expect(record.status).toBe('Waiting')
  record.verified_by_user = 'Modelo revisado en /status'
  updateReady(record, { agent_status: 'idle' })
  expect(record.status).toBe('Ready')
})
