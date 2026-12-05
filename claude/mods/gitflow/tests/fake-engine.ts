// Dobles de prueba: un repositorio simulado que responde como git, sin tocar repositorios reales.
// - installFakeEngine: responde bajo el motor del kit (pruebas de UI de punta a punta).
// - fakeDollar: un $ en memoria para probar los módulos de dominio de forma aislada.
import type { EngineInterface, On, ProcessRunInit, ProcessRunResult, VcsDiffFile } from 'claude-code'

export type GitReply = { exitCode?: number; stdout?: string; stderr?: string }

export type FakeRepo = {
  root: string
  /** Salida de `git status --porcelain=v2 --branch -z`. */
  status: string
  remotes?: string[]
  hooksPath?: string
  hasHusky?: boolean
  /** Respuestas por prefijo de argv (sin «git»), p. ej. 'push' o 'fetch'. */
  replies?: Record<string, GitReply>
  diff?: VcsDiffFile[]
  /** Texto que devuelve el modelo; null simula una respuesta vacía. */
  modelReply?: string | null
}

export type Recorder = {
  git: { argv: string[]; stdin?: string; env?: Record<string, string> }[]
  toasts: string[]
  prompts: string[]
  opened: string[]
  modelCalls: number
}

/** Registros de porcelain v2 unidos con NUL, como los emite git con -z. */
export function porcelain(...records: string[]): string {
  return records.map(record => `${record}\0`).join('')
}

export const HEADER = (branch: string, upstream: string | null, ahead: number, behind: number) => [
  '# branch.oid 0123456789abcdef',
  `# branch.head ${branch}`,
  ...(upstream ? [`# branch.upstream ${upstream}`, `# branch.ab +${ahead} -${behind}`] : []),
]

const result = (exitCode: number, stdout = '', stderr = ''): ProcessRunResult => ({
  exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false,
})

export function newRecorder(): Recorder {
  return { git: [], toasts: [], prompts: [], opened: [], modelCalls: 0 }
}

export const FAKE_STASH_SHA = 'feedfacefeedfacefeedfacefeedfacefeedface'

/** Responde a un `git ...` como lo haría el repositorio simulado, y lo registra. */
export function answerGit(repo: FakeRepo, rec: Recorder, argv: readonly string[], init?: ProcessRunInit): ProcessRunResult {
  const args = argv.slice(1)
  rec.git.push({ argv: [...args], ...(init?.stdin !== undefined ? { stdin: init.stdin } : {}), ...(init?.env ? { env: init.env } : {}) })
  const line = args.join(' ')
  const custom = Object.entries(repo.replies ?? {}).find(([prefix]) => line.startsWith(prefix))
  if (custom) return result(custom[1].exitCode ?? 0, custom[1].stdout ?? '', custom[1].stderr ?? '')
  if (line.startsWith('rev-parse --show-toplevel')) return result(0, `${repo.root}\n`)
  if (line.startsWith('rev-parse --absolute-git-dir')) return result(0, `${repo.root}/.git\n`)
  if (line.startsWith('rev-parse --short HEAD')) return result(0, 'abc1234\n')
  if (line === 'remote') return result(0, (repo.remotes ?? ['origin']).join('\n'))
  if (line.startsWith('config --get core.hooksPath')) return repo.hooksPath ? result(0, `${repo.hooksPath}\n`) : result(1)
  if (line.includes('status --porcelain=v2')) return result(0, repo.status)
  if (line.startsWith('stash list')) {
    // La entrada más reciente es la del último `stash push` registrado (su -m).
    const pushed = [...rec.git].reverse().find(call => call.argv[0] === 'stash' && call.argv[1] === 'push')
    return result(0, pushed ? `${FAKE_STASH_SHA} On main: ${pushed.argv[3] ?? ''}\n` : '')
  }
  return result(0)
}

const isHusky = (path: string) => path.replace(/\\/g, '/').endsWith('/.husky')

function modelResult(repo: FakeRepo) {
  const text = repo.modelReply === undefined ? '{"type":"feat","scope":"app","description":"agrega pantalla"}' : repo.modelReply
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  return text === null
    ? { isAnswered: false as const, reason: 'empty-reply' as const, usage }
    : { isAnswered: true as const, text, usage }
}

const diffOf = (repo: FakeRepo, paths?: readonly string[]) => ({
  base: 'HEAD',
  files: (repo.diff ?? []).filter(file => !paths || paths.includes(file.path)),
})

/** Responde, bajo el motor del kit, a cada llamada de $ que hace GitFlow. */
export function installFakeEngine(on: On, repo: FakeRepo): Recorder {
  const rec = newRecorder()
  on('process.run', (_, e) => ({ value: answerGit(repo, rec, e.argv, e.init) }))
  on('vcs.detect', () => ({ vcs: 'git', root: repo.root, mainRoot: null, revision: null, branch: null, defaultBranch: null, remote: null }))
  on('vcs.diff', (_, e) => diffOf(repo, e.paths))
  // El motor entrega rutas absolutas nativas (en Windows, con barras invertidas).
  on('fs.exists', (_, e) => ({ value: Boolean(repo.hasHusky && isHusky(e.path)) }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', () => ({ value: 'line one\nline two' }))
  on('command.register', () => ({ value: { command: 'gitflow' } }))
  on('ui.open', (_, e) => {
    rec.opened.push(e.id)
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    rec.toasts.push(String(e.text ?? ''))
    return { value: undefined }
  })
  on('session.redact', (_, e) => ({ value: e.text }))
  on('model.complete', (_, e) => {
    rec.modelCalls++
    rec.prompts.push(String(e.prompt))
    return { value: modelResult(repo) }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return rec
}

/** Un $ en memoria con solo lo que usan los módulos de dominio. */
export function fakeDollar(repo: FakeRepo): { $: EngineInterface; rec: Recorder } {
  const rec = newRecorder()
  const store = new Map<string, unknown>()
  const fake = {
    process: { run: async (argv: readonly string[], init?: ProcessRunInit) => answerGit(repo, rec, argv, init) },
    fs: {
      exists: async (path: string) => Boolean(repo.hasHusky && isHusky(path)),
      list: async () => [],
      read: async () => 'line one\nline two',
    },
    vcs: {
      detect: async () => ({ vcs: 'git', root: repo.root, mainRoot: null, revision: null, branch: null, defaultBranch: null, remote: null }),
      diff: async (input: { paths?: readonly string[] }) => diffOf(repo, input.paths),
    },
    store: {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: unknown) => void store.set(key, value),
    },
    session: { redact: async (text: string) => text },
    model: {
      complete: async (request: { prompt: unknown }) => {
        rec.modelCalls++
        rec.prompts.push(String(request.prompt))
        return modelResult(repo)
      },
    },
  }
  return { $: fake as unknown as EngineInterface, rec }
}

/** Todos los argv de git que modifican algo (excluye lecturas). */
export function mutations(rec: Recorder): string[] {
  return rec.git
    .map(call => call.argv.join(' '))
    .filter(line => /^(commit|push|pull|add|merge|reset|checkout|clean|rebase|stash|restore)\b/.test(line))
}
