// Reconocedor de diálogos de aprobación/pregunta (puro).
// Reglas: solo hay respuestas si el menú se reconoce exactamente; nunca se ofrecen opciones que
// amplían permisos ("don't ask again", auto-accept, bypass…).
import type { AgentView, Choice, ChoiceRole, InboxRequest, RequestKind } from '../../types'

/** Arneses cuyo menú numerado (tecla = número u atajo anunciado) está reconocido. */
export const RECOGNIZED_HARNESSES: readonly string[] = ['claude', 'codex']

const SELECTORS = ['❯', '›', '>', '▶', '●', '→']
const ELEVATING = [
  "don't ask again", 'do not ask again', 'dont ask again', 'always', 'auto-accept', 'auto accept', 'bypass',
  'for this session', 'for all', 'allow all', 'remember', 'yolo', 'skip permission', 'dangerously',
]

export type Recognized = { kind: RequestKind; question: string; detail: string[]; options: Choice[] }

/** Parsea `  ❯ 1. Yes` → [1, "Yes"]. */
export function optionLine(line: string): [number, string] | null {
  let rest = line.trimStart()
  const first = Array.from(rest)[0]
  if (first && SELECTORS.includes(first)) rest = rest.slice(first.length).trimStart()
  const match = /^(\d)(?:\. |\) )(.*)$/.exec(rest)
  if (!match) return null
  const label = (match[2] ?? '').trim()
  return label ? [Number(match[1]), label] : null
}

/** Atajo que la opción anuncia al final, p. ej. `Yes, proceed (y)` o `No … (esc)`. */
export function shortcut(label: string): string | null {
  const match = /\(([^()]*)\)\s*$/.exec(label.trimEnd())
  const inner = match?.[1]
  if (inner === undefined) return null
  return inner === 'esc' || /^[a-z]$/.test(inner) ? inner : null
}

function classify(label: string, kind: RequestKind): { role: ChoiceRole; isAllowed: boolean; reason: string | null } {
  const lower = label.toLowerCase()
  if (ELEVATING.some(marker => lower.includes(marker))) {
    return { role: 'elevating', isAllowed: false, reason: 'Ampliaría permisos o autonomía; respóndelo en el panel si lo deseas.' }
  }
  const starts = (words: string[]) => words.some(word => lower.startsWith(word))
  if (starts(['yes', 'allow', 'approve', 'proceed', 'accept', 'sí', 'si,'])) return { role: 'approveOnce', isAllowed: true, reason: null }
  if (starts(['no', 'reject', 'deny', 'cancel', 'decline'])) return { role: 'reject', isAllowed: true, reason: null }
  // En permisos, una opción ambigua no se ofrece.
  if (kind === 'permission') return { role: 'choice', isAllowed: false, reason: 'Opción ambigua en una solicitud de permiso.' }
  return { role: 'choice', isAllowed: true, reason: null }
}

const RULE_CHARS = /^[─━\-═╭╮╰╯│ ]+$/

/** Reconoce un menú numerado al final de la pantalla; null si no hay coincidencia exacta. */
export function recognize(screen: string): Recognized | null {
  const lines = screen.split('\n').map(line => line.trimEnd())
  let end = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (optionLine(lines[i] ?? '')) {
      end = i
      break
    }
  }
  if (end < 0) return null
  let start = end
  while (start > 0 && optionLine(lines[start - 1] ?? '')) start--
  const parsed = lines.slice(start, end + 1).map(optionLine).filter((item): item is [number, string] => item !== null)
  if (parsed.length < 2 || parsed.some(([n], i) => n !== i + 1)) return null
  // La pregunta: línea terminada en '?' entre las 6 anteriores al bloque.
  let questionAt = -1
  for (let i = start - 1; i >= Math.max(0, start - 6); i--) {
    if ((lines[i] ?? '').trim().endsWith('?')) {
      questionAt = i
      break
    }
  }
  if (questionAt < 0) return null
  const question = (lines[questionAt] ?? '').trim()
  // Lo que haya entre la pregunta y las opciones (p. ej. `$ comando` en Codex) es contexto.
  const between = lines.slice(questionAt + 1, start).map(line => line.trim()).filter(Boolean)
  // Contexto encima de la pregunta, hasta una regla horizontal o 12 líneas.
  const detail: string[] = []
  for (let i = questionAt - 1; i >= 0 && detail.length < 12; i--) {
    const text = (lines[i] ?? '').trim()
    const ruleCount = Array.from(text).filter(c => '─━-═'.includes(c)).length
    if (ruleCount >= 8 && RULE_CHARS.test(text)) break
    const clean = text.replace(/^[│╭╰╮╯]+|[│╭╰╮╯]+$/g, '').trim()
    if (clean) detail.push(clean)
  }
  detail.reverse()
  detail.push(...between)
  const q = question.toLowerCase()
  const labels = parsed.map(([, label]) => label.toLowerCase()).join(' | ')
  const kind: RequestKind = labels.includes('keep planning') || q.includes('plan')
    ? 'planApproval'
    : ['proceed', 'run the following', 'allow', 'make this edit', 'permission', 'execute', 'apply'].some(word => q.includes(word))
      ? 'permission'
      : 'question'
  const options = parsed.map(([index, label]): Choice => ({ index, label, key: shortcut(label) ?? String(index), ...classify(label, kind) }))
  return { kind, question, detail, options }
}

/** Texto que identifica el diálogo (pregunta, contexto y opciones), estable frente a cambios ajenos. */
export function fingerprintMaterial(recognized: Recognized | null, screen: string): string {
  if (!recognized || recognized.options.length === 0) return screen.split('\n').map(line => line.trimEnd()).join('\n')
  return `${recognized.question}\n${recognized.detail.join('\n')}\n${recognized.options.map(o => `${o.index}:${o.label}`).join('\n')}`
}

/**
 * Aprobación retenida: aprobar el diálogo nativo de plan de Claude saca al agente del modo Plan,
 * así que no se ofrece para agentes registrados en Plan. Para el resto se avisa al confirmar.
 */
export function withheldReason(kind: RequestKind, view: Pick<AgentView, 'origin' | 'mode'> | null): string | null {
  if (kind !== 'planApproval' || !view) return null
  if (view.origin === 'reg' && view.mode.value === 'Plan') {
    return 'Registrado en modo Plan: aprobar aquí lo sacaría de Plan. Revisa el plan en la pestaña Plans.'
  }
  return null
}

export function approveOnce(request: InboxRequest): Choice | null {
  return request.options.find(choice => choice.role === 'approveOnce' && choice.isAllowed) ?? null
}
