// Sugerencia de mensajes Conventional Commits: heurística local gratuita e IA (Haiku) bajo demanda,
// con caché por hash del diff para no pagar dos veces el mismo análisis.
import type { EngineInterface, VcsDiffFile } from 'claude-code'
import type { FileChange, Suggestion } from '../../types'
import { isNoisy, isSensitive } from '../domain/sensitive'
import { baseName, hashText } from '../util'

export type Language = 'es' | 'en'

export const COMMIT_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'] as const

const PATCH_BUDGET = 6_000
const PATCH_PER_FILE = 1_500
const CACHE_KEY = 'suggestions'
const CACHE_SIZE = 20

/** Clave del diff: cambia si cambia el contenido de cualquier archivo seleccionado. */
export function diffKeyOf(files: readonly VcsDiffFile[]): string {
  return hashText(files.map(file => `${file.path}\u0001${file.added}\u0001${file.removed}\u0001${file.patch ?? ''}`).join('\u0002'))
}

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w./-]+\))?!?: \S.{0,99}$/

/** Valida la primera línea; devuelve un aviso o null. */
export function lintMessage(message: string): string | null {
  const subject = message.split('\n')[0]?.trim() ?? ''
  if (!subject) return 'Message is empty'
  if (!CONVENTIONAL.test(subject)) return 'Not a Conventional Commit: type(scope): description'
  if (subject.length > 72) return `Subject is ${subject.length} chars (72 recommended)`
  return null
}

function typeFromPaths(files: readonly FileChange[]): (typeof COMMIT_TYPES)[number] {
  const paths = files.map(file => file.path.replace(/\\/g, '/'))
  const every = (test: (path: string) => boolean) => paths.length > 0 && paths.every(test)
  if (every(path => /\.(md|mdx|txt|rst|adoc)$/i.test(path) || /(^|\/)docs?\//i.test(path))) return 'docs'
  if (every(path => /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$/i.test(path))) return 'test'
  if (every(path => /^\.github\/workflows\/|^\.gitlab-ci|^\.circleci\/|azure-pipelines/i.test(path))) return 'ci'
  if (every(path => /(^|\/)(package\.json|Dockerfile|Makefile|.*\.lock|pnpm-lock\.yaml|tsconfig.*\.json|vite\.config\.\w+)$/i.test(path))) return 'build'
  if (files.every(file => file.kind === 'added')) return 'feat'
  return 'chore'
}

function scopeFromPaths(files: readonly FileChange[]): string | null {
  const dirs = files.map(file => {
    const parts = file.path.replace(/\\/g, '/').split('/')
    if (parts.length === 1) return null
    const first = parts[0] ?? ''
    return ['src', 'packages', 'apps', 'lib'].includes(first) && parts.length > 2 ? parts[1] ?? first : first
  })
  const first = dirs[0]
  if (!first || dirs.some(dir => dir !== first)) return null
  return first.replace(/^\./, '').replace(/[^\w./-]/g, '') || null
}

/** Mensaje sin IA: tipo por rutas, scope por directorio común, descripción en el idioma elegido. */
export function heuristicMessage(files: readonly FileChange[], language: Language): string {
  const type = typeFromPaths(files)
  const scope = scopeFromPaths(files)
  const single = files.length === 1 ? baseName(files[0]?.path ?? '') : null
  const kind = files.length === 1 ? files[0]?.kind : null
  const description = language === 'es'
    ? single
      ? `${kind === 'added' ? 'agrega' : kind === 'deleted' ? 'elimina' : 'actualiza'} ${single}`
      : `actualiza ${files.length} archivos`
    : single
      ? `${kind === 'added' ? 'add' : kind === 'deleted' ? 'remove' : 'update'} ${single}`
      : `update ${files.length} files`
  return `${type}${scope ? `(${scope})` : ''}: ${description}`
}

/** Texto mínimo para el modelo: estadística completa + parches recortados, sin sensibles ni ruido. */
export function buildPromptBody(files: readonly VcsDiffFile[]): string {
  const visible = files.filter(file => !isSensitive(file.path))
  const stat = visible.map(file => `${file.path}${file.isUntracked ? ' (new)' : ''} +${file.added} -${file.removed}`).join('\n')
  let budget = PATCH_BUDGET
  const patches: string[] = []
  for (const file of visible) {
    if (budget <= 0) break
    if (file.isBinary || isNoisy(file.path) || !file.patch) continue
    const piece = file.patch.slice(0, Math.min(PATCH_PER_FILE, budget))
    budget -= piece.length
    patches.push(`--- ${file.path}\n${piece}`)
  }
  return `Changed files:\n${stat}\n\nDiff excerpts:\n${patches.join('\n\n') || '(none)'}`
}

const SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: [...COMMIT_TYPES] },
    scope: { type: 'string' },
    description: { type: 'string' },
  },
  required: ['type', 'scope', 'description'],
  additionalProperties: false,
}

/** Interpreta la respuesta del modelo; null si no es válida. */
export function parseModelReply(text: string): string | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0]
  if (!json) return null
  try {
    const reply = JSON.parse(json) as { type?: unknown; scope?: unknown; description?: unknown }
    const type = typeof reply.type === 'string' ? reply.type.trim().toLowerCase() : ''
    if (!(COMMIT_TYPES as readonly string[]).includes(type)) return null
    const scope = typeof reply.scope === 'string' ? reply.scope.trim().replace(/[^\w./-]/g, '') : ''
    const description = typeof reply.description === 'string' ? reply.description.trim().replace(/\.$/, '') : ''
    if (!description) return null
    const message = `${type}${scope ? `(${scope})` : ''}: ${description}`
    return message.length > 100 ? message.slice(0, 100) : message
  } catch {
    return null
  }
}

type CacheEntry = { key: string; message: string }

async function readCache($: EngineInterface): Promise<CacheEntry[]> {
  try {
    const value = await $.store.get(CACHE_KEY)
    return Array.isArray(value) ? (value as CacheEntry[]).filter(entry => typeof entry?.key === 'string') : []
  } catch {
    return []
  }
}

async function writeCache($: EngineInterface, entry: CacheEntry): Promise<void> {
  try {
    const entries = (await readCache($)).filter(item => item.key !== entry.key)
    await $.store.set(CACHE_KEY, [entry, ...entries].slice(0, CACHE_SIZE))
  } catch {
    // La caché es una optimización: si falla, solo se pierde el ahorro.
  }
}

/**
 * Devuelve la sugerencia para el diff dado. Orden: caché persistente → IA → heurística.
 * `force` (Regenerate) salta la caché.
 */
export async function suggest(
  $: EngineInterface,
  input: { files: readonly FileChange[]; diff: readonly VcsDiffFile[]; language: Language; isAiEnabled: boolean; force: boolean },
): Promise<Suggestion> {
  const key = diffKeyOf(input.diff)
  const fallback: Suggestion = { key, message: heuristicMessage(input.files, input.language), source: 'heuristic' }
  if (!input.isAiEnabled || input.files.length === 0) return fallback

  if (!input.force) {
    const hit = (await readCache($)).find(entry => entry.key === key)
    if (hit) return { key, message: hit.message, source: 'ai' }
  }

  const languageName = input.language === 'es' ? 'Spanish' : 'English'
  const body = await $.session.redact(buildPromptBody(input.diff))
  const result = await $.model.complete({
    model: 'haiku',
    system:
      `You write one Conventional Commits subject for a git diff. Reply only with JSON {"type","scope","description"}. ` +
      `type is one of ${COMMIT_TYPES.join(', ')}. scope is a short lowercase area name or "". ` +
      `description is in ${languageName}, imperative mood, lowercase, at most 60 characters, no trailing period.` +
      (input.language === 'es' ? ' Example: {"type":"feat","scope":"dashboard","description":"mejora el diseño responsive"}' : ''),
    prompt: body,
    maxTokens: 200,
    schema: SCHEMA,
    timeoutMs: 20_000,
  })
  if (!result.isAnswered) return fallback
  const message = parseModelReply(result.text)
  if (!message) return fallback
  await writeCache($, { key, message })
  return { key, message, source: 'ai' }
}
