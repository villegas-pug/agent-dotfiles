// Acciones de la pestaña Delegate: editar la configuración, descubrir arneses, revisar el plan y
// lanzarlo. El lanzamiento revalida el plan y exige el mismo token; Bypass pide una confirmación aparte.
import type { EngineInterface } from 'claude-code'
import type { AgentDraft, DelegateForm, HarnessInfo, Review } from '../../types'
import type { Actions } from '../actions'
import { HARNESSES } from '../adapters/types'
import { discoverHarness } from '../adapters/discover'
import { MODES, PERMISSIONS, type Plan, STRATEGIES } from '../orchestration/model'
import { planRun } from '../orchestration/plan'
import { herdrContext, planIo, startRun } from '../orchestration/runtime'
import type { Runtime } from '../runtime'
import { EMPTY_FORM, getDelegate, setDelegate, setSelected, setTab } from '../state'
import { errorText } from '../util'

export type TextField = 'name' | 'task' | 'deliverable' | 'model'
export type CycleField = 'harness' | 'mode' | 'permission' | 'isolation' | 'model' | 'effort'
export type ToggleField = 'strict_read_only' | 'allow_plan_approximation' | 'confirm_bypass'

/** Valores por defecto coherentes: Plan estricto solo donde el arnés lo verifica (OpenCode). */
function withDefaults(agent: AgentDraft): AgentDraft {
  const isPlan = agent.mode === 'Plan'
  const isStrict = isPlan && agent.harness === 'opencode'
  return { ...agent, strict_read_only: isStrict, allow_plan_approximation: isPlan && !isStrict, permission: isPlan && agent.permission === 'Bypass' ? 'Default' : agent.permission }
}

export function newAgent(index: number): AgentDraft {
  return withDefaults({
    name: `agent-${String(index).padStart(2, '0')}`, harness: 'claude', mode: 'Plan', permission: 'Default', model: '', effort: '',
    task: '', deliverable: '', isolation: 'shared', strict_read_only: false, allow_plan_approximation: false, confirm_bypass: false,
  })
}

/** Configuración tal como la valida el planificador (sin campos vacíos opcionales). */
export function toConfig(form: DelegateForm): Record<string, unknown> {
  return {
    objective: form.objective,
    strategy: form.strategy,
    agents: form.agents.map(agent => {
      const out: Record<string, unknown> = {
        name: agent.name, harness: agent.harness, mode: agent.mode, permission: agent.permission, task: agent.task, isolation: agent.isolation,
        strict_read_only: agent.mode === 'Plan' && agent.strict_read_only, allow_plan_approximation: agent.allow_plan_approximation,
        confirm_bypass: agent.permission === 'Bypass' && agent.confirm_bypass,
      }
      if (agent.model) out['model'] = agent.model
      if (agent.effort) out['effort'] = agent.effort
      if (agent.deliverable) out['deliverable'] = agent.deliverable
      return out
    }),
  }
}

export function reviewOf(plan: Plan, config: Record<string, unknown>): Review {
  const lines = plan.agents.map(agent => {
    const launch = plan.launch[agent.name]
    const deps = agent.depends_on.length > 0 ? ` ← ${agent.depends_on.join(', ')}` : ''
    const args = launch?.args.length ? ` · ${launch.args.join(' ')}` : ''
    return `${agent.name} · ${agent.harness} · ${agent.mode}/${agent.permission}${agent.strict_read_only ? ' · strict read-only' : ''}${agent.isolation === 'worktree' ? ' · worktree' : ''}${deps}${args}`
  })
  for (const [name, launch] of Object.entries(plan.launch)) for (const check of launch.checkpoints) lines.push(`${name}: check → ${check}`)
  return {
    token: plan.confirmation ?? '',
    strategy: plan.strategy,
    lines,
    bypass: plan.agents.filter(agent => agent.permission === 'Bypass').map(agent => agent.name),
    config: JSON.stringify(config),
  }
}

function infoOf(report: Awaited<ReturnType<typeof discoverHarness>>): HarnessInfo {
  return {
    kind: report.kind, version: report.version, auth: report.auth, permissions: report.permissions,
    models: report.models.map(m => ({ id: m.id, efforts: m.efforts })), modelInput: report.modelInput,
    efforts: report.efforts, notes: report.notes,
  }
}

function cycle<T>(values: readonly T[], current: T): T {
  return values[(values.indexOf(current) + 1) % values.length] as T
}

export function registerDelegate($: EngineInterface, rt: Runtime, act: Actions) {
  /** Cualquier edición invalida la revisión: hay que revisar de nuevo antes de lanzar. */
  async function edit(change: (form: DelegateForm) => DelegateForm): Promise<void> {
    await setDelegate($, form => ({ ...change(form), review: null, error: null }))
  }

  async function editAgent(index: number, change: (agent: AgentDraft, form: DelegateForm) => AgentDraft): Promise<void> {
    await edit(form => ({ ...form, agents: form.agents.map((agent, i) => (i === index ? change(agent, form) : agent)) }))
  }

  async function addAgent(): Promise<void> {
    await edit(form => ({ ...form, agents: [...form.agents, newAgent(form.agents.length + 1)], selected: form.agents.length }))
  }

  async function removeAgent(index: number): Promise<void> {
    await edit(form => ({ ...form, agents: form.agents.filter((_, i) => i !== index), selected: Math.max(0, Math.min(form.selected, form.agents.length - 2)) }))
  }

  async function selectAgent(index: number): Promise<void> {
    await setDelegate($, form => ({ ...form, selected: index }))
  }

  async function cycleStrategy(): Promise<void> {
    await edit(form => ({ ...form, strategy: cycle(STRATEGIES, form.strategy as (typeof STRATEGIES)[number]) }))
  }

  async function cycleField(index: number, field: CycleField): Promise<void> {
    await editAgent(index, (agent, form) => {
      const info = form.harnesses[agent.harness]
      if (field === 'harness') return withDefaults({ ...agent, harness: cycle(HARNESSES, agent.harness as (typeof HARNESSES)[number]), model: '', effort: '' })
      if (field === 'mode') return withDefaults({ ...agent, mode: cycle(MODES, agent.mode as (typeof MODES)[number]) })
      if (field === 'permission') {
        const choices = info?.permissions.length ? info.permissions : [...PERMISSIONS]
        return { ...agent, permission: cycle(choices, agent.permission), confirm_bypass: false }
      }
      if (field === 'isolation') return { ...agent, isolation: agent.isolation === 'shared' ? 'worktree' : 'shared' }
      if (field === 'model') return { ...agent, model: cycle(['', ...(info?.models.map(m => m.id) ?? [])], agent.model), effort: '' }
      const efforts = info?.modelInput === 'free' ? info.efforts : info?.models.find(m => m.id === agent.model)?.efforts ?? []
      return { ...agent, effort: cycle(['', ...efforts], agent.effort) }
    })
  }

  async function toggle(index: number, field: ToggleField): Promise<void> {
    await editAgent(index, agent => ({ ...agent, [field]: !agent[field] }))
  }

  act.registerDraft('field', async (draft, text) => {
    const [scope, index, field] = draft.target.split(':')
    if (scope === 'objective') await edit(form => ({ ...form, objective: text }))
    else await editAgent(Number(index), agent => ({ ...agent, [field as TextField]: field === 'name' ? text.trim() : text }))
    return null
  })

  async function editText(index: number | null, field: TextField | 'objective'): Promise<void> {
    const form = await getDelegate($)
    if (index === null) return act.startDraft('field', 'objective', form.objective, 'Common objective')
    const agent = form.agents[index]
    if (!agent) return
    await act.startDraft('field', `agent:${index}:${field}`, agent[field as TextField], `${agent.name} · ${field}`)
  }

  async function discover(): Promise<void> {
    const form = await getDelegate($)
    const kinds = [...new Set(form.agents.map(agent => agent.harness))]
    if (kinds.length === 0) return
    await act.withBusy(`Discovering ${kinds.join(', ')}…`, async () => {
      const context = await herdrContext($, rt)
      const found: Record<string, HarnessInfo> = {}
      for (const kind of kinds) found[kind] = infoOf(await discoverHarness($, kind, context.caller.cwd))
      await setDelegate($, current => ({ ...current, harnesses: { ...current.harnesses, ...found } }))
      return { tone: 'success', text: kinds.map(kind => `${kind} ${found[kind]?.version ?? 'not installed'} (${found[kind]?.auth})`).join(' · ') }
    })
  }

  async function review(): Promise<void> {
    const form = await getDelegate($)
    await act.withBusy('Validating the configuration…', async () => {
      const config = toConfig(form)
      try {
        const plan = await planRun(config, await herdrContext($, rt), planIo($))
        await setDelegate($, current => ({ ...current, review: reviewOf(plan, config), error: null }))
        return { tone: 'success', text: `Plan valid (${plan.strategy}). Review it and launch.` }
      } catch (error) {
        await setDelegate($, current => ({ ...current, review: null, error: errorText(error) }))
        return { tone: 'error', text: errorText(error) }
      }
    })
  }

  async function requestLaunch(): Promise<void> {
    const form = await getDelegate($)
    const pending = form.review
    if (!pending) return
    if (pending.bypass.length > 0) {
      await act.requestConfirm({
        action: 'delegate-bypass',
        target: pending.token,
        summary: `Authorize Bypass for ${pending.bypass.join(', ')}?`,
        warning: 'Bypass skips every approval and sandbox: those agents can run any command and edit any file without asking.',
        payload: {},
      })
      return
    }
    await confirmLaunch(pending)
  }

  async function confirmLaunch(pending: Review): Promise<void> {
    await act.requestConfirm({
      action: 'delegate-launch',
      target: pending.token,
      summary: `Launch ${pending.lines.filter(line => !line.includes(': check →')).length} agent(s) (${pending.strategy})? Panes split from this session's pane.`,
      warning: null,
      payload: {},
    })
  }

  act.register('delegate-bypass', async confirm => {
    const pending = (await getDelegate($)).review
    if (!pending || pending.token !== confirm.target) return { tone: 'warning', text: 'The plan changed. Review it again.' }
    await confirmLaunch(pending)
    return null
  })

  act.register('delegate-launch', async confirm => {
    const pending = (await getDelegate($)).review
    if (!pending || pending.token !== confirm.target) return { tone: 'warning', text: 'The plan changed. Review it again.' }
    const { dir, state } = await startRun($, rt, JSON.parse(pending.config), pending.token)
    await setDelegate($, () => EMPTY_FORM)
    const first = state.plan.agents[0]?.name
    if (first) await setSelected($, selected => ({ ...selected, results: `${dir}|${first}` }))
    await setTab($, () => 'results')
    const failed = Object.entries(state.agents).filter(([, record]) => record.status === 'Failed' || record.status === 'Unknown')
    return failed.length > 0
      ? { tone: 'warning', text: `Launched with issues: ${failed.map(([name, record]) => `${name} ${record.status}`).join(', ')}` }
      : { tone: 'success', text: 'Agents launched. Advance the run from Results to dispatch the tasks.' }
  })

  async function reset(): Promise<void> {
    await setDelegate($, () => EMPTY_FORM)
  }

  return { addAgent, removeAgent, selectAgent, cycleStrategy, cycleField, toggle, editText, discover, review, requestLaunch, reset }
}

export type DelegateActions = ReturnType<typeof registerDelegate>
