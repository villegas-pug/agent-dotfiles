// Ejecución de git sin shell, sin prompts interactivos y con errores clasificados.
import type { EngineInterface } from 'claude-code'

export type GitErrorKind =
  | 'auth'
  | 'offline'
  | 'nonFastForward'
  | 'locked'
  | 'conflict'
  | 'wouldOverwrite'
  | 'noUpstream'
  | 'timeout'
  | 'unknown'

export type GitResult =
  | { isOk: true; stdout: string; stderr: string }
  | { isOk: false; kind: GitErrorKind; message: string; stdout: string }

export type GitRunOptions = {
  timeoutMs?: number
  stdin?: string
  /** Para lecturas periódicas: no toma locks opcionales (no compite con el usuario). */
  isReadOnly?: boolean
}

// Sin TTY (Windows/no interactivo) un prompt de credenciales colgaría hasta el timeout.
const BASE_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_LITERAL_PATHSPECS: '1',
  LC_ALL: 'C',
  LANG: 'C',
}

const PATTERNS: readonly [GitErrorKind, RegExp][] = [
  ['auth', /Authentication failed|Permission denied|could not read (Username|Password)|terminal prompts disabled|HTTP 40[13]|requested URL returned error: 40[13]|invalid credentials/i],
  ['offline', /Could not resolve host|unable to access|Connection (timed out|refused|reset)|Network is unreachable|Could not read from remote repository|Operation timed out|unable to connect/i],
  ['nonFastForward', /non-fast-forward|\[rejected\]|fetch first|Not possible to fast-forward|diverging branches|cannot fast-forward/i],
  ['locked', /index\.lock|Unable to create '.*\.lock'|another git process/i],
  ['wouldOverwrite', /would be overwritten/i],
  ['conflict', /CONFLICT|unmerged|needs merge|fix conflicts/i],
  ['noUpstream', /no upstream|has no upstream|no tracking information/i],
]

export function classifyGitError(stderr: string): GitErrorKind {
  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(stderr)) return kind
  }
  return 'unknown'
}

/** Mensaje legible y accionable para cada clase de error. */
export function describeGitError(kind: GitErrorKind, raw: string): string {
  const firstLine = raw.split('\n').map(line => line.trim()).find(Boolean) ?? 'git failed'
  switch (kind) {
    case 'auth': return 'Authentication failed: configure a credential helper or SSH key (no prompts are shown here)'
    case 'offline': return 'Remote unreachable: check your connection; GitFlow will retry'
    case 'nonFastForward': return 'Rejected: the remote moved. Pull first (no force push is ever used)'
    case 'locked': return 'Another git process holds the lock (.git/index.lock): try again in a moment'
    case 'wouldOverwrite': return 'Local changes would be overwritten: commit them first'
    case 'conflict': return 'Conflicts detected: resolve them in your editor'
    case 'noUpstream': return 'Branch has no upstream: publish it first'
    case 'timeout': return 'git took too long and was stopped'
    default: return firstLine
  }
}

export async function runGit(
  $: EngineInterface,
  cwd: string,
  args: readonly string[],
  options: GitRunOptions = {},
): Promise<GitResult> {
  const env = options.isReadOnly ? { ...BASE_ENV, GIT_OPTIONAL_LOCKS: '0' } : BASE_ENV
  try {
    const result = await $.process.run(['git', ...args], {
      cwd,
      env,
      timeoutMs: options.timeoutMs ?? 15_000,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    })
    if (result.exitCode === 0) return { isOk: true, stdout: result.stdout, stderr: result.stderr }
    const raw = result.stderr || result.stdout
    const kind = classifyGitError(raw)
    return { isOk: false, kind, message: describeGitError(kind, raw), stdout: result.stdout }
  } catch (error) {
    // process.run rechaza si no arranca o si vence el timeout.
    const text = error instanceof Error ? error.message : String(error)
    const kind: GitErrorKind = /time|killed/i.test(text) ? 'timeout' : 'unknown'
    return { isOk: false, kind, message: describeGitError(kind, text), stdout: '' }
  }
}
