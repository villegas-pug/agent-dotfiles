// Respuesta del Inbox con garantías: opción no permitida, envío único, duplicado, obsoleta,
// sesión anfitriona y arnés sin reconocedor.
import { expect, test } from 'claude-code/testing'
import type { AgentView } from '../types'
import { buildViews } from '../hooks/domain/registry'
import { parseAgents } from '../hooks/herdr/parse'
import type { Runtime } from '../hooks/runtime'
import { answerRequest, inspectRequest } from '../hooks/sources/inbox'
import { fakeDollar, newWorld, type World } from './fake-herdr'
import { CLAUDE_BASH } from './fixtures'

const RT: Runtime = {
  options: { refreshMs: 3000, palette: 'dark' }, root: '/state', hostPane: 'w1:p1', tempDir: null, home: null,
  claudeDir: null, codexDir: null, isInsideHerdr: true, socket: null,
}

function world(harness = 'claude', pane = 'w1:p2'): World {
  return newWorld([{ pane_id: pane, terminal_id: 't1', agent: harness, agent_status: 'blocked', state_change_seq: 7, screen: CLAUDE_BASH }])
}

function view(w: World): AgentView {
  const live = parseAgents(w.agents)
  return buildViews(live, [], null, () => null, RT.hostPane)[0]!
}

test('inbox: no permitida, envío único auditado y duplicado rechazado', async () => {
  const w = world()
  const { $, files } = fakeDollar(w)
  const inspected = await inspectRequest($, view(w), 'bash_permission_prompt', 1)
  if (!inspected.isOk) throw new Error(inspected.message)
  const request = inspected.value
  expect((await answerRequest($, RT, request, 2)).isOk).toBe(false)
  const first = await answerRequest($, RT, request, 1)
  expect(first.isOk).toBe(true)
  expect(w.sent).toEqual([['w1:p2', '1']])
  const second = await answerRequest($, RT, request, 1)
  expect(second.isOk ? 'ok' : second.code).toBe('duplicate')
  expect(w.sent.length).toBe(1)
  expect((files.get('/state/activity.jsonl') ?? '').includes('inbox_answer')).toBe(true)
})

test('inbox: una solicitud obsoleta no envía teclas', async () => {
  const w = world()
  const { $ } = fakeDollar(w)
  const inspected = await inspectRequest($, view(w), null, 1)
  if (!inspected.isOk) throw new Error(inspected.message)
  w.agents[0]!.state_change_seq = 8
  const answer = await answerRequest($, RT, inspected.value, 1)
  expect(answer.isOk ? 'ok' : answer.code).toBe('stale')
  expect(w.sent.length).toBe(0)
})

test('inbox: nunca responde por la sesión anfitriona', async () => {
  const w = world('claude', 'w1:p1')
  const { $ } = fakeDollar(w)
  const inspected = await inspectRequest($, view(w), null, 1)
  if (!inspected.isOk) throw new Error(inspected.message)
  const answer = await answerRequest($, RT, inspected.value, 1)
  expect(answer.isOk ? 'ok' : answer.code).toBe('not_allowed')
  expect(w.sent.length).toBe(0)
})

test('inbox: un arnés sin reconocedor no tiene opciones pero conserva la pantalla', async () => {
  const w = world('opencode')
  const { $ } = fakeDollar(w)
  const inspected = await inspectRequest($, view(w), null, 1)
  if (!inspected.isOk) throw new Error(inspected.message)
  expect(inspected.value.kind).toBe('unrecognized')
  expect(inspected.value.options.length).toBe(0)
  expect(inspected.value.screen.includes('Do you want to proceed?')).toBe(true)
})
