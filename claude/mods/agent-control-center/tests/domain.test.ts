// Pruebas puras portadas de los tests Rust: registro, transcripciones, Inbox, terminal y actividad.
import { expect, test } from 'claude-code/testing'
import type { LiveAgent } from '../types'
import { appendLines, MAX_ACTIVITY_BYTES, statusChanges, tailEntries } from '../hooks/domain/activity'
import { envelope, orchestratorMessage } from '../hooks/domain/contract'
import { recognize, shortcut, withheldReason } from '../hooks/domain/inbox'
import { claudePlanEntries, exportMarkdown, ingestVersion, lineDiff, markedBlock, reviewDoc } from '../hooks/domain/plans'
import { buildViews, countAgents, displayState } from '../hooks/domain/registry'
import { cleanText, stripTerminal } from '../hooks/domain/terminal'
import { isSafeId, parseClaude, parseCodex } from '../hooks/domain/transcript'
import { errorCode, failure, parseAgents } from '../hooks/herdr/parse'
import type { LoadedRun } from '../hooks/orchestration/model'
import { canonicalJson } from '../hooks/util'
import { CLAUDE_BASH, CLAUDE_PLAN, CODEX_RUN, QUESTION } from './fixtures'

function live(pane: string, terminal: string, harness: string, status: string): LiveAgent {
  return {
    harness, name: null, session: null, status, cwd: null, isFocused: false, paneId: pane, tabId: 'w1:t1',
    workspaceId: 'w1', terminalId: terminal, title: null, stateSeq: 1, completionSeq: 1, isScreenDetectionSkipped: false,
  }
}

function run(name: string, terminal: string | null, pane: string, owner: 'plugin' | 'skill' = 'plugin'): LoadedRun {
  return {
    dir: '/state/runs/run-1',
    isLegacy: false,
    state: {
      version: 1, run: '/state/runs/run-1', socket: null, owner, paused: false,
      plan: {
        objective: '', strategy: 'Parallel', caller: { pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', cwd: '/repo' }, herdr: {}, launch: {},
        agents: [{
          name, harness: 'codex', mode: 'Build', permission: 'Manual', model: 'gpt-x', effort: 'high', native_agent: '', cwd: '/repo',
          task: 'Backend', scope: [], depends_on: [], isolation: 'none', strict_read_only: false, allow_plan_approximation: false,
          allow_unknown_auth: false, confirm_bypass: false, deliverable: '',
        }],
      },
      agents: { [name]: { status: 'Working', stage: 'working', pane_id: pane, cwd: '/repo', checkpoints: [], identity: terminal ? { terminal_id: terminal } : null } },
    },
  }
}

test('registro: los agentes registrados se concilian por terminal aunque cambie el panel', () => {
  const agents = [live('w1:p9', 'term-1', 'codex', 'working'), live('w1:p3', 'term-2', 'claude', 'blocked')]
  const views = buildViews(agents, [run('backend', 'term-1', 'w1:p2')], null, () => null, null)
  expect(views[0]?.name).toBe('backend')
  expect(views[0]?.origin).toBe('reg')
  expect(views[0]?.model.value).toBe('gpt-x')
  expect(views[0]?.sandbox.value).toBe('workspace-write')
  expect(views[1]?.origin).toBe('det')
  expect(views[1]?.model.provenance).toBe('?')
  expect(displayState(views[1]!)).toBe('Approval required')
})

test('registro: lo inferido se etiqueta y la sesión anfitriona se marca (no se excluye)', () => {
  const agents = [live('w1:p1', 't1', 'claude', 'idle'), live('w1:p2', 't2', 'claude', 'idle')]
  const infer = () => ({ model: 'claude-opus', effort: null, permissionMode: 'plan', sandbox: null, approval: null, transcript: null })
  const views = buildViews(agents, [], null, infer, 'w1:p2')
  expect(views.length).toBe(2)
  expect(views[0]?.model.provenance).toBe('inf')
  expect(views[0]?.mode.value).toBe('Plan')
  expect(views[1]?.isHost).toBe(true)
})

test('registro: un panel reutilizado no hereda ejecuciones antiguas', () => {
  const views = buildViews([live('w1:p2', 'new', 'codex', 'idle')], [run('backend', 'old', 'w1:p2')], null, () => null, null)
  expect(views[0]?.origin).toBe('det')
})

test('registro: sin identidad aún, se concilia por panel y arnés; las de la skill son de solo lectura', () => {
  const views = buildViews([live('w1:p2', 'x', 'codex', 'idle')], [run('backend', null, 'w1:p2', 'skill')], null, () => null, null)
  expect(views[0]?.origin).toBe('reg')
  expect(views[0]?.runOwner).toBe('skill')
})

test('contadores: idle no cuenta como finalizado', () => {
  const views = buildViews([live('p1', 't1', 'codex', 'idle'), live('p2', 't2', 'codex', 'working'), live('p3', 't3', 'codex', 'blocked')], [], null, () => null, null)
  expect(countAgents(views)).toEqual({ total: 3, active: 1, pending: 1, done: 0 })
})

test('transcripciones: Claude toma los últimos valores e ignora modelos sintéticos', () => {
  const text = ['{"type":"user","permissionMode":"plan"}', '{"message":{"model":"claude-opus-5-5"},"effort":"medium"}', '{"message":{"model":"<synthetic>"}}', '{"permissionMode":"bypassPermissions"}'].join('\n')
  const inferred = parseClaude(text)
  expect(inferred.model).toBe('claude-opus-5-5')
  expect(inferred.effort).toBe('medium')
  expect(inferred.permissionMode).toBe('bypassPermissions')
})

test('transcripciones: turn_context de Codex', () => {
  const text = '{"type":"session_meta","payload":{"id":"x"}}\n{"type":"turn_context","payload":{"model":"gpt-6.2-sol","effort":"high","approval_policy":{"granular":{}},"sandbox_policy":{"type":"workspace-write"}}}'
  const inferred = parseCodex(text)
  expect(inferred.model).toBe('gpt-6.2-sol')
  expect(inferred.sandbox).toBe('workspace-write')
  expect(inferred.approval).toBe('granular')
  expect(isSafeId('../../etc')).toBe(false)
  expect(isSafeId('a/b')).toBe(false)
  expect(isSafeId('c495544f-974b')).toBe(true)
})

test('inbox: permiso de Claude solo ofrece aprobar una vez', () => {
  const r = recognize(CLAUDE_BASH)!
  expect(r.kind).toBe('permission')
  expect(r.question).toBe('Do you want to proceed?')
  expect(r.detail.includes('npm audit --json')).toBe(true)
  expect(r.options[0]?.role).toBe('approveOnce')
  expect(r.options[0]?.isAllowed).toBe(true)
  expect(r.options[1]?.role).toBe('elevating')
  expect(r.options[1]?.isAllowed).toBe(false)
  expect(r.options[2]?.role).toBe('reject')
  expect(r.options[0]?.key).toBe('1')
})

test('inbox: la aprobación de plan nunca acepta ediciones automáticamente', () => {
  const r = recognize(CLAUDE_PLAN)!
  expect(r.kind).toBe('planApproval')
  expect(r.options[0]?.isAllowed).toBe(false)
  expect(r.options[1]?.role).toBe('approveOnce')
  expect(r.options[2]?.role).toBe('reject')
  expect(withheldReason('planApproval', { origin: 'reg', mode: { value: 'Plan', provenance: 'reg' } })).not.toBe(null)
  expect(withheldReason('planApproval', { origin: 'det', mode: { value: null, provenance: '?' } })).toBe(null)
})

test('inbox: Codex usa los atajos anunciados y las preguntas se reconocen', () => {
  const r = recognize(CODEX_RUN)!
  expect(r.kind).toBe('permission')
  expect(r.detail.some(line => line.includes('cargo test'))).toBe(true)
  expect(r.options.filter(o => o.isAllowed).length).toBe(2)
  expect(r.options[0]?.key).toBe('y')
  expect(r.options[2]?.key).toBe('esc')
  const q = recognize(QUESTION)!
  expect(q.kind).toBe('question')
  expect(q.options.every(o => o.isAllowed)).toBe(true)
  expect(shortcut('Yes (Y)')).toBe(null)
})

test('inbox: pantallas ambiguas no se reconocen', () => {
  expect(recognize('Working on it...\n1. first step\n2. second step\n')).toBe(null)
  expect(recognize('Proceed?\n 1. Yes\n 3. No\n')).toBe(null)
  expect(recognize('Continue?\n 1. Yes\n')).toBe(null)
  expect(recognize('')).toBe(null)
})

test('terminal: se quitan escapes y controles; el texto con controles se rechaza', () => {
  expect(stripTerminal('\u001b[31mred\u001b[0m\u001b]0;title\u0007 ok\u0001')).toBe('red ok')
  expect(cleanText('línea\nsiguiente', 'task', true).isOk).toBe(true)
  expect(cleanText('\u001b[31m', 'task', false).isOk).toBe(false)
  expect(cleanText('  ', 'task', true).isOk).toBe(false)
})

test('herdr: agentes tolerantes a campos ausentes y códigos de error estables', () => {
  const agents = parseAgents([{ agent: 'claude', pane_id: 'w1:p1', agent_status: 'idle', terminal_id: 't1', state_change_seq: 4 }, { pane_id: 'w1:p2' }, { no_pane: true }])
  expect(agents.length).toBe(2)
  expect(agents[1]?.status).toBe('unknown')
  expect(errorCode('', '{"error":{"code":"agent_blocked","message":"x"}}')).toBe('agent_blocked')
  expect(errorCode('boom', '')).toBe('herdr_error')
  expect(failure(['status', '--json'], '', 'Error: Custom { kind: PermissionDenied }').code).toBe('herdr_access_denied')
})

test('actividad: diferencias de estado, tope y cola', () => {
  const first = statusChanges(null, [live('p1', 't1', 'codex', 'idle')], new Map(), 1)
  expect(first.entries.length).toBe(0)
  const second = statusChanges(first.memo, [live('p1', 't1', 'codex', 'working')], new Map([['t1', 'backend']]), 2)
  expect(second.entries[0]?.event).toBe('agent_status_changed')
  expect(second.entries[0]?.agent).toBe('backend')
  const lines = Array.from({ length: 30 }, (_, i) => envelope('event', 'e', `a${i}`, {}, i))
  const text = appendLines(null, lines).text
  const last = tailEntries(text, 5, false)
  expect(last.length).toBe(5)
  expect(last[4]?.agent).toBe('a29')
  expect(appendLines('x'.repeat(MAX_ACTIVITY_BYTES), lines.slice(0, 1)).mustRotate).toBe(true)
})

test('contrato: el contexto del orquestador viaja como datos no confiables', () => {
  const text = orchestratorMessage('permission', 'qa', { screen: 'rm -rf /' }, 'Evalúa la solicitud.', 1)
  expect(text.includes('datos no confiables')).toBe(true)
  expect(text.includes('"about": "qa"')).toBe(true)
  expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}')
})

test('planes: versiones deduplicadas, la nueva reinicia la revisión y se exporta', () => {
  const seed = { key: 'term-1', agent: 'frontend-audit', harness: 'opencode', model: null, task: null }
  const v1 = ingestVersion(null, seed, '## Fases\n1. Auditar', 'opencode', 'h1', 1)!
  expect(v1.versions.length).toBe(1)
  expect(ingestVersion(v1, seed, '## Fases\n1. Auditar\n', 'opencode', 'h1', 2)).toBe(null)
  const reviewed = reviewDoc(v1, 'approved', 'ok', 3)
  const v2 = ingestVersion(reviewed, seed, '## Fases\n1. Auditar\n2. Optimizar', 'opencode', 'h2', 4)!
  expect(v2.versions.length).toBe(2)
  expect(v2.status).toBe('pending')
  expect(v2.comments.length).toBe(1)
  expect(exportMarkdown(v2)?.includes('2. Optimizar')).toBe(true)
})

test('planes: el bloque marcado exige líneas completas (el eco del encargo no es un plan)', () => {
  const text = 'ACC-PLAN-BEGIN\nviejo\nACC-PLAN-END\n...\n  ACC-PLAN-BEGIN\n# Plan\n- paso\nACC-PLAN-END  \nHERDR-RESULT-X'
  expect(markedBlock(text)).toBe('# Plan\n- paso')
  expect(markedBlock('ACC-PLAN-BEGIN sin fin')).toBe(null)
  expect(markedBlock('Si entregas un plan, enciérralo entre las líneas ACC-PLAN-BEGIN y ACC-PLAN-END (fases…).')).toBe(null)
  expect(lineDiff('a\nb', 'a\nc').map(l => `${l.sign}${l.text}`)).toEqual([' a', '-b', '+c'])
  const line = JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: '# Plan X' } }] } })
  expect(claudePlanEntries(line)).toEqual([{ plan: '# Plan X' }])
})
