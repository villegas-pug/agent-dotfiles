// Ejecución de punta a punta contra un Herdr simulado: lanzar con token, enviar el encargo, aceptar
// solo con evidencia nueva, no reenviar entregas ambiguas y exigir el mismo plan confirmado.
import { expect, test } from 'claude-code/testing'
import { advanceRun, agentAction, herdrContext, planIo, setPaused, startRun } from '../hooks/orchestration/runtime'
import { planRun } from '../hooks/orchestration/plan'
import type { Runtime } from '../hooks/runtime'
import { fakeDollar, newWorld, type World } from './fake-herdr'

const CWD = 'C:\\repo'

const RT: Runtime = {
  options: { refreshMs: 3000, palette: 'dark' }, root: 'C:\\state', hostPane: 'w1:p1', tempDir: null, home: null,
  claudeDir: null, codexDir: null, isInsideHerdr: true, socket: null,
}

function world(): World {
  const w = newWorld([], [{ pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', cwd: CWD, width: 200, height: 50 }])
  w.dirs.push(CWD)
  w.tools = {
    'codex --version': 'codex-cli 0.173.0',
    'codex --help': '--model --sandbox --ask-for-approval --config',
    'codex login status': 'Logged in using ChatGPT',
    'codex debug models': JSON.stringify({ models: [{ slug: 'gpt-x', display_name: 'GPT X', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] }] }),
  }
  return w
}

const CONFIG = { agents: [{ name: 'backend', harness: 'codex', mode: 'Build', permission: 'Default', model: 'gpt-x', effort: 'high', task: 'Revisa el módulo de pagos.' }] }

async function confirmed(w: World) {
  const { $ } = fakeDollar(w)
  const plan = await planRun(CONFIG, await herdrContext($, RT), planIo($))
  return { $, token: plan.confirmation ?? '' }
}

async function message(work: Promise<unknown>): Promise<string> {
  try {
    await work
    return 'ok'
  } catch (error) {
    return (error as Error).message
  }
}

test('ejecución: un token distinto no lanza nada', async () => {
  const w = world()
  const { $ } = await confirmed(w)
  expect(await message(startRun($, RT, CONFIG, 'otro-token'))).toContain('El plan cambió')
  expect(w.agents.length).toBe(0)
})

test('ejecución: lanzar, enviar, revisar y aceptar solo con evidencia nueva', async () => {
  const w = world()
  const { $, token } = await confirmed(w)
  const { dir, state } = await startRun($, RT, CONFIG, token)
  expect(state.agents['backend']?.status).toBe('Ready')
  expect(w.agents[0]?.pane_id).toBe('w1:p2')
  const started = w.calls.find(call => call[0] === 'agent' && call[1] === 'start' && call[2] === 'backend')
  expect(started?.slice(-4)).toEqual(['--model', 'gpt-x', '-c', 'model_reasoning_effort="high"'])
  const advanced = await advanceRun($, RT, dir)
  expect(w.prompts.length).toBe(1)
  expect(advanced.agents['backend']?.status).toBe('Reviewing')
  // Lo que ya estaba en el encargo no vale como evidencia.
  expect(await message(agentAction($, RT, dir, 'backend', { kind: 'accept', evidence: 'Revisa el módulo de pagos.', summary: 'x' }))).toContain('fragmento nuevo')
  const accepted = await agentAction($, RT, dir, 'backend', { kind: 'accept', evidence: 'la revisión terminó con evidencia nueva', summary: 'Pagos revisados.' })
  expect(accepted.agents['backend']?.status).toBe('Completed')
  await advanceRun($, RT, dir)
  expect(w.prompts.length).toBe(1)
})

test('ejecución: una entrega ambigua nunca se reenvía', async () => {
  const w = world()
  w.answer = ''
  const { $, token } = await confirmed(w)
  const { dir } = await startRun($, RT, CONFIG, token)
  w.isPromptFailing = true
  const first = await advanceRun($, RT, dir)
  expect(first.agents['backend']?.dispatch_warning).toBe('timeout')
  await advanceRun($, RT, dir)
  expect(w.prompts.length).toBe(1)
})

test('ejecución: pausada no envía y el seguimiento exige reconciliar', async () => {
  const w = world()
  const { $, token } = await confirmed(w)
  const { dir } = await startRun($, RT, CONFIG, token)
  expect(await message(agentAction($, RT, dir, 'backend', { kind: 'followUp', task: 'Corrige' }))).toContain('reconcilia')
  await setPaused($, dir, true)
  expect(await message(advanceRun($, RT, dir))).toContain('pausada')
  expect(w.prompts.length).toBe(0)
})
