// Hechos verificables leídos del transcript sin usar IA: archivos tocados, tareas, plan aprobado,
// pruebas ejecutadas y estado Git. Solo se afirma lo que las herramientas realmente registraron.
import type { Provenance, Section } from '../../types'
import type { GitState } from '../git/snapshot'
import { makeSection } from '../store/format'
import { clip, firstLine } from '../util'

export type ToolUseLike = { tool: string; input: Record<string, unknown>; text?: string; isError?: boolean; result?: unknown }
export type MessageLike = { role: 'user' | 'assistant'; text: string; toolUses: readonly ToolUseLike[] }

export type Facts = {
  firstRequest: string | null
  files: string[]
  tasks: { done: string[]; pending: string[] } | null
  plan: { text: string; path: string | null; isApproved: boolean } | null
  tests: { command: string; isOk: boolean }[]
  /** Respuestas del usuario a preguntas de opciones (AskUserQuestion): decisiones explícitas. */
  decisions: { question: string; answer: string }[]
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const TEST_COMMAND = /\b(vitest|jest|pytest|mocha|playwright test|cargo test|go test|dotnet test|mvn test|gradle test|(npm|pnpm|yarn|bun) (run )?test|claude plugin test)\b/i
const REJECTED_PLAN = /rejected|doesn't want to proceed|not approved|user declined/i
const PLAN_PATH = /[^\s"'`]*\.claude[\\/]plans[\\/][^\s"'`]+\.md/
const MAX_FILES = 40
const MAX_TESTS = 8

/** Ruta relativa al repositorio y con «/»; si queda fuera de la raíz se conserva absoluta. */
export function relPath(path: string, root: string): string {
  const file = path.replace(/\\/g, '/')
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
  return base && file.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? file.slice(base.length + 1) : file
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const MAX_DECISIONS = 12
const ANSWER_PAIR = /"([^"]+)"="([^"]*)"/g

/**
 * Pares pregunta→respuesta de un AskUserQuestion: primero el resultado estructurado (`answers`) y,
 * si no está, el texto «"pregunta"="respuesta"». Si no se puede interpretar no se devuelve nada.
 */
export function parseAnswers(use: ToolUseLike): { question: string; answer: string }[] {
  const result = use.result as { answers?: unknown } | null | undefined
  const answers = result && typeof result === 'object' && result.answers && typeof result.answers === 'object' ? result.answers : null
  const pairs = answers
    ? Object.entries(answers as Record<string, unknown>).flatMap(([question, answer]) => (typeof answer === 'string' ? [{ question, answer }] : []))
    : [...(use.text ?? '').matchAll(ANSWER_PAIR)].map(match => ({ question: match[1] ?? '', answer: match[2] ?? '' }))
  return pairs.filter(pair => pair.question.trim() !== '' && pair.answer.trim() !== '')
}

export function extractFacts(messages: readonly MessageLike[], root: string): Facts {
  const touched = new Map<string, number>()
  let order = 0
  let tasks: Facts['tasks'] = null
  let plan: Facts['plan'] = null
  const tests: Facts['tests'] = []
  const decisions = new Map<string, string>()
  const firstRequest = messages.find(message => message.role === 'user' && message.text.trim() !== '')?.text.trim() ?? null

  for (const message of messages) {
    for (const use of message.toolUses) {
      order++
      if (EDIT_TOOLS.has(use.tool)) {
        const path = text(use.input['file_path']) || text(use.input['notebook_path'])
        if (path && !use.isError) touched.set(relPath(path, root), order)
      } else if (use.tool === 'TodoWrite' && Array.isArray(use.input['todos'])) {
        const done: string[] = []
        const pending: string[] = []
        for (const todo of use.input['todos'] as { content?: unknown; status?: unknown }[]) {
          const content = text(todo?.content)
          if (content) (todo.status === 'completed' ? done : pending).push(content)
        }
        tasks = { done, pending }
      } else if (use.tool === 'ExitPlanMode' && text(use.input['plan'])) {
        const result = use.text ?? ''
        plan = {
          text: text(use.input['plan']),
          path: PLAN_PATH.exec(result)?.[0] ?? PLAN_PATH.exec(text(use.input['plan']))?.[0] ?? null,
          isApproved: !use.isError && result !== '' && !REJECTED_PLAN.test(result),
        }
      } else if (use.tool === 'AskUserQuestion' && !use.isError) {
        // Una respuesta posterior a la misma pregunta reemplaza a la anterior.
        for (const { question, answer } of parseAnswers(use)) decisions.set(clip(question, 120), clip(answer, 160))
      } else if (SHELL_TOOLS.has(use.tool)) {
        const command = text(use.input['command'])
        if (TEST_COMMAND.test(command) && use.text !== undefined) tests.push({ command: firstLine(command, 100), isOk: !use.isError })
      }
    }
  }

  const files = [...touched.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_FILES).map(([path]) => path)
  return {
    firstRequest,
    files,
    tasks,
    plan,
    tests: tests.slice(-MAX_TESTS),
    decisions: [...decisions.entries()].slice(-MAX_DECISIONS).map(([question, answer]) => ({ question, answer })),
  }
}

const bullets = (items: readonly string[], max: number) =>
  [...items.slice(0, max).map(item => `- ${item}`), ...(items.length > max ? [`- … +${items.length - max} more`] : [])].join('\n')

/** Secciones que salen solo de hechos: no requieren modelo y se pueden regenerar sin coste. */
export function factSections(facts: Facts, git: GitState | null): Section[] {
  const sections: Section[] = []
  if (facts.decisions.length > 0) {
    sections.push(makeSection('approvedDecisions', facts.decisions.map(item => `- ${item.question} → ${item.answer}`).join('\n'), 'approved'))
  }
  if (facts.plan) {
    const provenance: Provenance = facts.plan.isApproved ? 'approved' : 'inferred'
    const where = facts.plan.path ? `Plan file: ${facts.plan.path}\n` : ''
    sections.push(makeSection('plan', `${where}${clip(facts.plan.text.trim(), 1_200)}`, provenance))
  }
  if (facts.files.length > 0) sections.push(makeSection('files', bullets(facts.files, 25), 'verified'))
  if (facts.tasks) {
    const lines = [...facts.tasks.done.map(item => `- [x] ${item}`), ...facts.tasks.pending.map(item => `- [ ] ${item}`)]
    sections.push(makeSection('tasks', lines.slice(0, 25).join('\n'), 'verified'))
  }
  if (facts.tests.length > 0) {
    sections.push(makeSection('tests', facts.tests.map(test => `- ${test.isOk ? '✓' : '✗'} \`${test.command}\``).join('\n'), 'verified'))
  }
  if (git) {
    const lines = [`Branch: ${git.branch ?? '(detached)'}`, `HEAD: ${git.head ? git.head.slice(0, 7) : '(no commits)'}`]
    if (git.dirty.length > 0) lines.push(`Uncommitted (${git.dirty.length}): ${git.dirty.slice(0, 8).join(', ')}${git.dirty.length > 8 ? ', …' : ''}`)
    sections.push(makeSection('repo', lines.join('\n'), 'verified'))
  }
  return sections
}
