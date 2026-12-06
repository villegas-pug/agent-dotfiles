// Dobles de prueba: un Herdr simulado que responde como la CLI, sin tocar paneles reales.
// - answerHerdr: respuesta a un argv `herdr …` según el mundo simulado (y lo registra).
// - fakeDollar: un $ en memoria (process, fs, store, clock, env) para probar módulos con efectos.
// - installFakeEngine: el mismo mundo bajo el motor del kit (pruebas de UI de punta a punta).
import type { EngineInterface, On, ProcessRunResult } from 'claude-code'

export type FakeAgent = {
  pane_id: string
  terminal_id: string
  agent: string
  agent_status: string
  state_change_seq: number
  name?: string
  screen?: string
  /** Estado al que pasa tras recibir teclas. */
  after_keys?: string
  tab_id?: string
  workspace_id?: string
  cwd?: string
  completion_seq?: number
  /** Título de la sesión que Herdr toma de la terminal. */
  terminal_title_stripped?: string
}

export type FakePane = { pane_id: string; tab_id: string; workspace_id: string; cwd: string; width: number; height: number }

export type World = {
  agents: FakeAgent[]
  sent: string[][]
  prompts: string[][]
  calls: string[][]
  panes: FakePane[]
  /** Salidas de otras CLIs por argv unido con espacios (arneses, git). */
  tools: Record<string, string>
  dirs: string[]
  /** El siguiente `agent prompt` falla tras entregarse a medias (entrega ambigua). */
  isPromptFailing?: boolean
  /** Respuesta que el agente deja en pantalla al terminar un turno. */
  answer?: string
  /** Etiquetas de `workspace list` / `tab list`; sin definir, Herdr "no las entrega" (error). */
  workspaces?: { workspace_id: string; label: string; number: number }[]
  tabs?: { tab_id: string; workspace_id: string; label: string; number: number }[]
}

export function newWorld(agents: FakeAgent[], panes: FakePane[] = []): World {
  return { agents, sent: [], prompts: [], calls: [], panes, tools: {}, dirs: [] }
}

const result = (exitCode: number, stdout = '', stderr = ''): ProcessRunResult => ({
  exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false,
})

const ok = (value: unknown) => result(0, JSON.stringify({ id: 'cli', result: value }))
const err = (code: string) => result(1, '', JSON.stringify({ error: { code, message: code } }))

export function answerHerdr(world: World, argv: readonly string[]): ProcessRunResult {
  const args = argv.slice(1)
  world.calls.push([...args])
  const [noun, verb, target] = args
  const find = () => world.agents.find(agent => agent.pane_id === target || agent.terminal_id === target || agent.name === target)
  const paneJson = (pane: FakePane) => ({ pane_id: pane.pane_id, tab_id: pane.tab_id, workspace_id: pane.workspace_id, cwd: pane.cwd })
  if (noun === 'workspace' && verb === 'list') return world.workspaces ? ok({ type: 'workspace_list', workspaces: world.workspaces }) : err('unexpected')
  if (noun === 'tab' && verb === 'list') return world.tabs ? ok({ tabs: world.tabs }) : err('unexpected')
  if (noun === 'status') return ok({ server: { running: true, compatible: true }, client: { version: '0.9.5' } })
  if (noun === 'pane' && verb === 'get') {
    const pane = world.panes.find(item => item.pane_id === target)
    return pane ? ok({ pane: paneJson(pane) }) : err('pane_not_found')
  }
  if (noun === 'pane' && verb === 'layout') {
    return ok({ layout: { zoomed: false, panes: world.panes.map(pane => ({ pane_id: pane.pane_id, rect: { width: pane.width, height: pane.height } })) } })
  }
  if (noun === 'pane' && verb === 'split') {
    const parent = world.panes.find(item => item.pane_id === target)
    if (!parent) return err('pane_not_found')
    const isRight = args[args.indexOf('--direction') + 1] === 'right'
    const pane: FakePane = { ...parent, pane_id: `w1:p${world.panes.length + 1}`, cwd: args[args.indexOf('--cwd') + 1] ?? parent.cwd }
    if (isRight) parent.width = pane.width = Math.floor(parent.width / 2)
    else parent.height = pane.height = Math.floor(parent.height / 2)
    world.panes.push(pane)
    return ok({ pane: paneJson(pane) })
  }
  if (noun === 'pane' && (verb === 'rename' || verb === 'report-metadata')) return ok({})
  if (noun === 'agent' && verb === 'start' && target === '--help') return result(0, 'Kind [possible values: claude, codex, opencode, kimi]')
  if (noun === 'agent' && verb === 'start') {
    const pane = world.panes.find(item => item.pane_id === args[args.indexOf('--pane') + 1])
    if (!pane) return err('pane_not_found')
    world.agents.push({
      pane_id: pane.pane_id, terminal_id: `t-${pane.pane_id}`, agent: args[args.indexOf('--kind') + 1] ?? '?', name: target,
      agent_status: 'idle', state_change_seq: 1, completion_seq: 0, tab_id: pane.tab_id, workspace_id: pane.workspace_id, cwd: pane.cwd, screen: 'ready',
    })
    return ok({})
  }
  if (noun === 'agent' && verb === 'list') return ok({ agents: world.agents.map(({ screen: _s, after_keys: _a, ...rest }) => rest) })
  if (noun === 'agent' && verb === 'get') {
    const agent = find()
    if (!agent) return err('pane_not_found')
    const { screen: _s, after_keys: _a, ...rest } = agent
    return ok({ agent: rest })
  }
  if (noun === 'agent' && verb === 'read') return find() ? result(0, find()?.screen ?? '') : err('pane_not_found')
  if (noun === 'agent' && verb === 'explain') return ok({ matched_rule: 'bash_permission_prompt' })
  if (noun === 'agent' && verb === 'send-keys') {
    const agent = find()
    if (!agent) return err('pane_not_found')
    world.sent.push(args.slice(2))
    agent.agent_status = agent.after_keys ?? 'working'
    agent.state_change_seq += 1
    return ok({})
  }
  if (noun === 'agent' && verb === 'prompt') {
    const agent = find()
    if (!agent) return err('pane_not_found')
    if (agent.agent_status === 'blocked') return err('agent_blocked')
    world.prompts.push(args.slice(2))
    const payload = args[3] ?? ''
    const marker = payload.split('\n').pop() ?? ''
    agent.state_change_seq += 2
    agent.completion_seq = (agent.completion_seq ?? 0) + 1
    agent.screen = `${agent.screen ?? ''}\n${world.answer ?? 'Resultado: la revisión terminó con evidencia nueva.'}\n${marker.slice(marker.lastIndexOf(' ') + 1)}`
    if (world.isPromptFailing) {
      world.isPromptFailing = false
      return err('timeout')
    }
    return ok({ agent: { agent_status: 'idle' } })
  }
  if (noun === 'agent' && verb === 'focus') return ok({})
  return err('unexpected')
}

/** $ en memoria con lo que usan los módulos con efectos. */
export function fakeDollar(world: World, env: Record<string, string> = {}): { $: EngineInterface; files: Map<string, string>; store: Map<string, { value: unknown; version: number }> } {
  const files = new Map<string, string>()
  const store = new Map<string, { value: unknown; version: number }>()
  let now = 1_000_000
  let version = 1
  const stat = (path: string) => {
    if (world.dirs.includes(path)) return { kind: 'dir', size: 0, mtimeMs: now, isLink: false, version: 1, realPath: path }
    const text = files.get(path)
    if (text === undefined) throw new Error('ENOENT')
    return { kind: 'file', size: new TextEncoder().encode(text).length, mtimeMs: now, isLink: false, version: hashVersion(text) }
  }
  const hashVersion = (text: string) => text.length + 1
  const fake = {
    process: {
      run: async (argv: readonly string[]) => {
        if (argv[0] === 'herdr') return answerHerdr(world, argv)
        world.calls.push([...argv])
        const out = world.tools[argv.join(' ')]
        return out === undefined ? result(127, '', 'not found') : result(0, out)
      },
    },
    env: { get: async (name: string) => env[name] },
    clock: {
      now: async () => now,
      sleep: async (ms: number) => void (now += ms),
    },
    fs: {
      stat: async (path: string) => stat(path),
      exists: async (path: string) => files.has(path),
      list: async () => [],
      read: async (path: string, options?: { offset?: number; length?: number }) => {
        const text = files.get(path)
        if (text === undefined) throw new Error('ENOENT')
        return options?.offset ? text.slice(options.offset) : text
      },
      write: async (path: string, text: string, options?: { ifVersion: number }) => {
        if (options) {
          const current = files.has(path) ? hashVersion(files.get(path) ?? '') : 0
          if (current !== options.ifVersion) return { isSet: false, version: current }
          files.set(path, text)
          return { isSet: true, version: hashVersion(text) }
        }
        files.set(path, text)
        return undefined
      },
      remove: async (path: string) => void files.delete(path),
      rename: async (from: string, to: string) => {
        files.set(to, files.get(from) ?? '')
        files.delete(from)
      },
    },
    store: {
      get: async (key: string, options?: { isVersioned: true }) => {
        const held = store.get(key)
        return options ? { value: held?.value, version: held?.version ?? 0 } : held?.value
      },
      set: async (key: string, value: unknown, options?: { ifVersion: number }) => {
        const current = store.get(key)?.version ?? 0
        if (options && current !== options.ifVersion) return { isSet: false, version: current }
        store.set(key, { value: JSON.parse(JSON.stringify(value)), version: ++version })
        return options ? { isSet: true, version } : undefined
      },
      delete: async (key: string) => void store.delete(key),
      keys: async () => [...store.keys()],
    },
  }
  return { $: fake as unknown as EngineInterface, files, store }
}

/** El mundo simulado bajo el motor del kit. */
export function installFakeEngine(on: On, world: World): void {
  on('process.run', (_, e) => ({ value: e.argv[0] === 'herdr' ? answerHerdr(world, e.argv) : result(127, '', 'not found') }))
  on('env.get', (_, e) => ({ value: ({ HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1', LOCALAPPDATA: '/local', TEMP: '/tmp', USERPROFILE: '/home' } as Record<string, string>)[e.name] }))
  on('fs.list', () => ({ value: [] }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: { isSet: true, version: 1 } }))
  on('command.register', () => ({ value: { command: 'acc' } }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}
