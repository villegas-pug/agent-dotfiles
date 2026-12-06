// Panel agrupado por workspace de punta a punta (motor del kit + Herdr simulado): etiquetas reales de workspace y
// tab, el workspace de la sesión anfitriona primero, colapso por clic y ningún id técnico como nombre.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { installFakeEngine, newWorld, type World } from './fake-herdr'

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, bodyColumns: 120, scroll: { offset: 0, bodyRows: 8 }, view: {} }
const paneProps = (bodyColumns: number, bodyRows: number) => ({ title: 'ACC', isFocused: true, bodyColumns, placement: 'dock' as const, scroll: { offset: 0, bodyRows }, view: {} })

/** Datos con la forma que entrega Herdr 0.9.5. El panel anfitrión del motor simulado es `w1:p1`. */
function world(): World {
  const w = newWorld([
    { pane_id: 'w1:p1', terminal_id: 't1', agent: 'claude', agent_status: 'working', state_change_seq: 1, workspace_id: 'wA', tab_id: 'wA:t1', terminal_title_stripped: 'Agent Control Center UI/UX' },
    { pane_id: 'wB:p1', terminal_id: 't2', agent: 'opencode', agent_status: 'idle', state_change_seq: 1, workspace_id: 'wB', tab_id: 'wB:t1', terminal_title_stripped: 'OC | git-commit' },
    { pane_id: 'wB:p3', terminal_id: 't3', agent: 'codex', agent_status: 'idle', state_change_seq: 1, workspace_id: 'wB', tab_id: 'wB:t3', terminal_title_stripped: 'spec-019-administracion' },
  ])
  w.workspaces = [{ workspace_id: 'wA', label: 'agent-dotfiles', number: 3 }, { workspace_id: 'wB', label: 'piip-monorepo', number: 4 }]
  w.tabs = [
    { tab_id: 'wA:t1', workspace_id: 'wA', label: '1', number: 1 },
    { tab_id: 'wB:t1', workspace_id: 'wB', label: '1', number: 1 },
    { tab_id: 'wB:t3', workspace_id: 'wB', label: '3', number: 3 },
  ]
  return w
}

async function boot($: Engine, on: On, w: World) {
  mock.store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  installFakeEngine(on, w)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
  await band.press({ key: 'expand' })
  await band.unmount()
  await clock.advance(5_000)
  return clock
}

const mountPane = ($: Engine, cols: number, rows: number) =>
  $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'Pane', requestId: 'agent-control-center', props: paneProps(cols, rows) })

async function keysOf(pane: Awaited<ReturnType<typeof mountPane>>, prefix: string): Promise<string[]> {
  const buttons = await pane.findAll({ type: 'Button' })
  return buttons.map(button => button.key ?? '').filter(key => key.startsWith(prefix))
}

test('agents: agrupados por workspace con su etiqueta, el de la sesión primero, y sin ids técnicos como nombre', async ($, on) => {
  await boot($, on, world())
  for (const [cols, rows] of [[120, 30], [80, 24], [52, 16]] as const) {
    const pane = await mountPane($, cols, rows)
    expect(await keysOf(pane, 'group:')).toEqual(['group:wA', 'group:wB'])
    expect(await keysOf(pane, 'agent:')).toEqual(['agent:t1', 'agent:t2', 'agent:t3'])
    expect(await pane.find({ type: 'Text', text: /agent-dotfiles/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /piip-monorepo/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /Agent Control Center UI/ })).toBeDefined()
    // El prefijo `OC | ` es del arnés y ya lo dice la columna del arnés.
    expect(await pane.find({ type: 'Text', text: /git-commit/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /OC \|/ })).toBeUndefined()
    // Ningún identificador de panel hace de nombre.
    expect(await pane.find({ type: 'Text', text: /wB:p[13]/ })).toBeUndefined()
    await pane.unmount()
  }
})

test('agents: un clic en el encabezado colapsa y expande el workspace; los contadores no se pierden', async ($, on) => {
  await boot($, on, world())
  const pane = await mountPane($, 120, 30)
  await pane.press({ key: 'group:wB' })
  expect(await keysOf(pane, 'agent:')).toEqual(['agent:t1'])
  expect(await pane.find({ type: 'Text', text: /2 agents/ })).toBeDefined()
  await pane.press({ key: 'group:wB' })
  expect(await keysOf(pane, 'agent:')).toEqual(['agent:t1', 'agent:t2', 'agent:t3'])
  await pane.unmount()
})

test('agents: la selección inicial es un agente, no el encabezado, y un encabezado solo ofrece colapsar', async ($, on) => {
  await boot($, on, world())
  const pane = await mountPane($, 120, 30)
  expect(await pane.find({ key: 'primary:output' })).toBeDefined()
  expect(await pane.find({ key: 'group-toggle' })).toBeUndefined()
  await pane.press({ key: 'group:wB' })
  expect(await pane.find({ key: 'group-toggle' })).toBeDefined()
  expect(await pane.find({ key: 'message' })).toBeUndefined()
  expect(await pane.find({ key: 'detail-toggle' })).toBeUndefined()
  await pane.unmount()
})

test('agents: con un solo workspace no hay encabezados', async ($, on) => {
  const w = world()
  w.agents = w.agents.filter(agent => agent.workspace_id === 'wB')
  await boot($, on, w)
  const pane = await mountPane($, 120, 30)
  expect(await keysOf(pane, 'group:')).toEqual([])
  expect(await keysOf(pane, 'agent:')).toEqual(['agent:t2', 'agent:t3'])
  await pane.unmount()
})
