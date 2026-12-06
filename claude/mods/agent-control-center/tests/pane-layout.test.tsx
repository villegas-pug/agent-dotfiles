// Panel adaptativo de punta a punta (motor del kit + Herdr simulado): cuántos agentes se ven con 1, 5, 11, 20 y 50
// agentes y distintas dimensiones, pestañas, filtros, búsqueda, detalle plegable, menú, visor y selección tras refrescos.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { budget, pickLayout } from '../hooks/ui/layout'
import { installFakeEngine, newWorld, type FakeAgent, type World } from './fake-herdr'
import { CLAUDE_BASH } from './fixtures'

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, bodyColumns: 120, scroll: { offset: 0, bodyRows: 8 }, view: {} }
const paneProps = (bodyColumns: number, bodyRows: number) => ({ title: 'ACC', isFocused: true, bodyColumns, placement: 'dock' as const, scroll: { offset: 0, bodyRows }, view: {} })

/** Tamaños (columnas × filas del cuerpo) para comparar antes y después con las mismas dimensiones. */
const SIZES: readonly (readonly [number, number])[] = [[52, 14], [60, 20], [80, 24], [80, 32], [120, 30], [160, 40], [200, 50]]
const COUNTS = [1, 5, 11, 20, 50] as const

/** n agentes: cada 5.º trabaja y cada 7.º está bloqueado con un diálogo de permiso. */
function crowd(n: number, over: (agent: FakeAgent, i: number) => FakeAgent = agent => agent): World {
  const agents = Array.from({ length: n }, (_, k) => {
    const i = k + 1
    const status = i % 7 === 0 ? 'blocked' : i % 5 === 0 ? 'working' : 'idle'
    return over({ pane_id: `w1:p${i}`, terminal_id: `t${i}`, agent: 'claude', agent_status: status, state_change_seq: i, name: `agent-${i}`, screen: status === 'blocked' ? CLAUDE_BASH : '' }, i)
  })
  return newWorld(agents)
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

async function mountPane($: Engine, cols: number, rows: number) {
  return $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'Pane', requestId: 'agent-control-center', props: paneProps(cols, rows) })
}

type Pane = Awaited<ReturnType<typeof mountPane>>

async function agentKeys(pane: Pane): Promise<string[]> {
  const buttons = await pane.findAll({ type: 'Button' })
  return buttons.map(button => button.key ?? '').filter(key => key.startsWith('agent:'))
}

// Un test por cantidad: cada uno arranca su propio motor y su propio Herdr simulado.
for (const n of COUNTS) {
  test(`agents: filas visibles = presupuesto del tier con ${n} agentes en todas las dimensiones`, async ($, on) => {
    await boot($, on, crowd(n))
    for (const [cols, rows] of SIZES) {
      const pane = await mountPane($, cols, rows)
      const expected = Math.min(n, budget(pickLayout({ cols, rows }), rows, { isDetailOpen: false }).listRows)
      expect((await agentKeys(pane)).length).toBe(expected)
      await pane.unmount()
    }
  })
}

test('agents: los 11 agentes del escenario se ven a la vez a 80×24 y a 52×16, sin controles de desplazamiento', async ($, on) => {
  await boot($, on, crowd(11))
  for (const [cols, rows] of [[80, 24], [52, 16]] as const) {
    const pane = await mountPane($, cols, rows)
    expect((await agentKeys(pane)).length).toBe(11)
    expect(await pane.find({ key: 'list-up' })).toBeUndefined()
    expect(await pane.find({ key: 'list-down' })).toBeUndefined()
    await pane.unmount()
  }
})

test('agents: con 50 agentes la lista se ventanea, avisa cuántos quedan fuera y se mueve con ▼', async ($, on) => {
  await boot($, on, crowd(50))
  const pane = await mountPane($, 80, 24)
  expect((await agentKeys(pane)).length).toBe(16)
  expect(await pane.find({ key: 'list-down' })).toBeDefined()
  expect(await pane.find({ key: 'list-up' })).toBeUndefined()
  // Cada pulsación avanza una página (15 filas): a la segunda la ventana ya se desplazó.
  await pane.press({ key: 'list-down' })
  await pane.press({ key: 'list-down' })
  expect(await pane.find({ key: 'list-up' })).toBeDefined()
  expect((await agentKeys(pane)).length).toBe(16)
  await pane.unmount()
})

test('pestañas: las seis siguen accesibles en cualquier tier y se puede navegar entre ellas', async ($, on) => {
  await boot($, on, crowd(11))
  for (const [cols, rows] of [[52, 14], [80, 24], [160, 40]] as const) {
    const pane = await mountPane($, cols, rows)
    for (const tab of ['agents', 'inbox', 'plans', 'results', 'activity', 'delegate']) {
      expect(await pane.find({ key: `tab:${tab}` })).toBeDefined()
    }
    for (const tab of ['inbox', 'plans', 'results', 'activity', 'delegate', 'agents']) {
      await pane.press({ key: `tab:${tab}` })
      expect(await pane.find({ key: 'tab:agents' })).toBeDefined()
    }
    await pane.unmount()
  }
})

test('agents: filtros por estado, búsqueda por nombre y selección por clic', async ($, on) => {
  await boot($, on, crowd(20))
  const pane = await mountPane($, 120, 30)
  expect((await agentKeys(pane)).length).toBe(20)

  await pane.press({ key: 'flt:blocked' })
  expect((await agentKeys(pane)).sort()).toEqual(['agent:t14', 'agent:t7'])
  await pane.press({ key: 'flt:all' })

  await pane.press({ key: 'search' })
  await pane.input({ key: 'search', text: 'agent-1', kind: 'change' })
  // agent-1 y agent-10 … agent-19
  expect((await agentKeys(pane)).length).toBe(11)
  await pane.press({ key: 'search-close' })
  expect((await agentKeys(pane)).length).toBe(20)

  await pane.press({ key: 'agent:t3' })
  expect(await pane.find({ key: 'primary:sendTask' })).toBeDefined()
  await pane.unmount()
})

test('agents: el detalle nace colapsado y lo desconocido se agrupa bajo Metadata unavailable', async ($, on) => {
  await boot($, on, crowd(11))
  const pane = await mountPane($, 80, 24)
  expect(await pane.find({ key: 'sec:agents:unavailable' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: '?' })).toBeUndefined()
  await pane.press({ key: 'detail-toggle' })
  expect(await pane.find({ key: 'sec:agents:unavailable' })).toBeDefined()
  await pane.press({ key: 'sec:agents:unavailable' })
  expect(await pane.find({ type: 'Text', text: /Model/ })).toBeDefined()
  await pane.press({ key: 'detail-toggle' })
  expect(await pane.find({ key: 'sec:agents:unavailable' })).toBeUndefined()
  await pane.unmount()
})

test('agents: en compact las acciones secundarias y las del panel viven en Actions ▾', async ($, on) => {
  await boot($, on, crowd(11))
  const pane = await mountPane($, 52, 14)
  expect(await pane.find({ key: 'refresh' })).toBeUndefined()
  const menus = (await pane.findAll({ type: 'Button' })).filter(button => (button.key ?? '').startsWith('menu:'))
  expect(menus.length).toBe(1)
  await pane.press({ key: menus[0]!.key! })
  expect(await pane.find({ key: 'refresh' })).toBeDefined()
  expect(await pane.find({ key: 'compact' })).toBeDefined()
  await pane.unmount()
})

test('agents: el visor ampliado abre y vuelve; la acción primaria de un bloqueado solo navega al Inbox', async ($, on) => {
  const w = crowd(14)
  await boot($, on, w)
  const pane = await mountPane($, 120, 30)
  await pane.press({ key: 'agent:t7' })
  expect(await pane.find({ key: 'primary:reviewRequest' })).toBeDefined()
  await pane.press({ key: 'zoom' })
  expect(await pane.find({ key: 'viewer-close' })).toBeDefined()
  await pane.press({ key: 'viewer-close' })
  expect(await pane.find({ key: 'viewer-close' })).toBeUndefined()
  await pane.press({ key: 'primary:reviewRequest' })
  // Solo navega: no se envió nada al agente ni hay confirmación pendiente.
  expect(w.sent.length).toBe(0)
  expect(await pane.find({ key: 'confirm' })).toBeUndefined()
  expect(await pane.find({ key: 'req:t7:7' })).toBeDefined()
  await pane.unmount()
})

test('agents: un refresco que cambia el estado no pierde la selección', async ($, on) => {
  const w = crowd(14)
  const clock = await boot($, on, w)
  const pane = await mountPane($, 120, 30)
  await pane.press({ key: 'agent:t7' })
  expect(await pane.find({ key: 'primary:reviewRequest' })).toBeDefined()
  const target = w.agents.find(agent => agent.terminal_id === 't7')!
  target.agent_status = 'working'
  target.screen = ''
  target.state_change_seq += 1
  await clock.advance(5_000)
  await pane.redraw()
  // Sigue seleccionado t7 (ahora trabajando): su acción primaria cambia a Output, no a la del primer agente.
  expect(await pane.find({ key: 'primary:output' })).toBeDefined()
  expect(await agentKeys(pane)).toContain('agent:t7')
  await pane.unmount()
})

test('agents: nombres muy largos no rompen el dibujo en el tier más estrecho', async ($, on) => {
  const w = crowd(6, (agent, i) => (i === 2 ? { ...agent, name: `${'revisor-de-seguridad-'.repeat(5)}final`, cwd: `F:\\${'carpeta-larga\\'.repeat(12)}app` } : agent))
  await boot($, on, w)
  const pane = await mountPane($, 52, 14)
  expect((await agentKeys(pane)).length).toBe(6)
  await pane.unmount()
})
