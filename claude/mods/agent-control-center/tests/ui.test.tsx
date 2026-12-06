// UI de punta a punta con el motor del kit y un Herdr simulado: la banda abre el panel, las opciones
// que amplían permisos nunca son botones, toda respuesta pasa por una confirmación y la sesión
// anfitriona no tiene botones en el Inbox.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { installFakeEngine, newWorld, type World } from './fake-herdr'
import { CLAUDE_BASH } from './fixtures'

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, bodyColumns: 120, scroll: { offset: 0, bodyRows: 8 }, view: {} }
const paneProps = (bodyColumns: number) => ({ title: 'ACC', isFocused: true, bodyColumns, placement: 'dock' as const, scroll: { offset: 0, bodyRows: 60 }, view: {} })

function world(): World {
  return newWorld([
    { pane_id: 'w1:p2', terminal_id: 't2', agent: 'claude', agent_status: 'blocked', state_change_seq: 7, screen: CLAUDE_BASH },
    { pane_id: 'w1:p1', terminal_id: 't1', agent: 'claude', agent_status: 'blocked', state_change_seq: 3, screen: CLAUDE_BASH },
  ])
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

test('inbox: la opción elevadora no es botón y responder exige confirmar', async ($, on) => {
  const w = world()
  const clock = await boot($, on, w)
  for (const width of [80, 120, 200]) {
    const pane = await $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'Pane', requestId: 'agent-control-center', props: paneProps(width) })
    await pane.press({ key: 'tab:inbox' })
    await pane.press({ key: 'req:t2:7' })
    expect(await pane.find({ key: 'opt:t2:7:1' })).toBeDefined()
    expect(await pane.find({ key: 'opt:t2:7:2' })).toBeUndefined()
    expect(await pane.find({ key: 'opt:t2:7:3' })).toBeDefined()
    await pane.unmount()
  }
  const pane = await $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'Pane', requestId: 'agent-control-center', props: paneProps(120) })
  await pane.press({ key: 'tab:inbox' })
  await pane.press({ key: 'req:t2:7' })
  await pane.press({ key: 'opt:t2:7:1' })
  expect(w.sent.length).toBe(0)
  expect(await pane.find({ key: 'confirm' })).toBeDefined()
  await pane.press({ key: 'confirm' })
  await clock.advance(5_000)
  expect(w.sent).toEqual([['w1:p2', '1']])
  await pane.unmount()
})

test('inbox: la sesión anfitriona no tiene botones de respuesta', async ($, on) => {
  const w = world()
  await boot($, on, w)
  const pane = await $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'Pane', requestId: 'agent-control-center', props: paneProps(120) })
  await pane.press({ key: 'tab:inbox' })
  await pane.press({ key: 'req:t1:3' })
  expect(await pane.find({ type: 'Text', text: /current Claude Code session/ })).toBeDefined()
  expect(await pane.find({ key: 'opt:t1:3:1' })).toBeUndefined()
  await pane.unmount()
})

test('banda: un dibujo previo al primer sondeo se actualiza solo al llegar el snapshot', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  installFakeEngine(on, world())
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const band = await $.ui.mount({ plugin: 'agent-control-center', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })
  await clock.settle()
  expect(await band.find({ key: 'expand' })).toBeDefined()
  await band.unmount()
})
