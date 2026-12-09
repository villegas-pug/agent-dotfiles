// Parte narrativa del handoff con Haiku: una única llamada, bajo demanda, sobre un digest acotado y
// redactado. Nunca se usa otro modelo: si Haiku falla se devuelve solo lo determinista.
import type { EngineInterface } from 'claude-code'
import type { Section } from '../../types'
import { makeSection } from '../store/format'
import { clip, hashText } from '../util'

export const NARRATIVE = ['objective', 'state', 'requirements', 'decisions', 'risks', 'next'] as const
type NarrativeId = (typeof NARRATIVE)[number]

export type Narrative = { name: string; sections: Partial<Record<NarrativeId, string>> }
export type Summary = { isOk: true; narrative: Narrative } | { isOk: false; reason: string }

const CACHE_KEY = 'summaries'
const CACHE_SIZE = 10

const SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    objective: { type: 'string' },
    state: { type: 'string' },
    requirements: { type: 'string' },
    decisions: { type: 'string' },
    risks: { type: 'string' },
    next: { type: 'string' },
  },
  required: ['name', ...NARRATIVE],
  additionalProperties: false,
}

const SYSTEM =
  'You write a compact technical handoff so another session can continue a coding task. ' +
  'Reply only with JSON. Use only what the input states; never invent. Use "" when something is unknown. ' +
  'Write in the same language as the user messages. Bullets start with "- ", max 5 per field, one short line each. ' +
  'name: 2-5 words describing the task. objective: one sentence. state: where the work stands. ' +
  'requirements: user requirements and constraints. ' +
  'decisions: choices, preferences, rejections and constraints the USER explicitly expressed, or technical decisions actually taken; ' +
  'do not repeat the ALREADY RECORDED DECISIONS and use "" when there are none. ' +
  'risks: errors, blockers, open risks. next: concrete next steps.'

/** Interpreta la respuesta; null si no es JSON utilizable. */
export function parseNarrative(textValue: string): Narrative | null {
  const json = /\{[\s\S]*\}/.exec(textValue)?.[0]
  if (!json) return null
  try {
    const reply = JSON.parse(json) as Record<string, unknown>
    const sections: Narrative['sections'] = {}
    for (const id of NARRATIVE) {
      const value = typeof reply[id] === 'string' ? (reply[id] as string).trim() : ''
      if (value) sections[id] = clip(value, 900)
    }
    const name = typeof reply['name'] === 'string' ? clip((reply['name'] as string).trim(), 60) : ''
    return Object.keys(sections).length > 0 || name ? { name, sections } : null
  } catch {
    return null
  }
}

/** Secciones narrativas; son «inferred»: el modelo interpreta, no verifica. */
export function narrativeSections(narrative: Narrative): Section[] {
  return NARRATIVE.flatMap(id => (narrative.sections[id] ? [makeSection(id, narrative.sections[id] ?? '', 'inferred')] : []))
}

type CacheEntry = { key: string; narrative: Narrative }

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
    const rest = (await readCache($)).filter(item => item.key !== entry.key)
    await $.store.set(CACHE_KEY, [entry, ...rest].slice(0, CACHE_SIZE))
  } catch {
    // La caché solo ahorra tokens: si falla, no pasa nada.
  }
}

export async function summarize($: EngineInterface, digest: string): Promise<Summary> {
  const key = hashText(digest)
  const hit = (await readCache($)).find(entry => entry.key === key)
  if (hit) return { isOk: true, narrative: hit.narrative }

  // Se redacta antes de enviar: el digest puede contener fragmentos del transcript.
  const body = await $.session.redact(digest)
  const result = await $.model.complete({
    model: 'haiku',
    effort: 'low',
    system: SYSTEM,
    prompt: body,
    maxTokens: 900,
    schema: SCHEMA,
    timeoutMs: 25_000,
  })
  if (!result.isAnswered) return { isOk: false, reason: `Haiku unavailable (${result.reason})` }
  const narrative = parseNarrative(result.text)
  if (!narrative) return { isOk: false, reason: 'Haiku returned an unusable reply' }
  await writeCache($, { key, narrative })
  return { isOk: true, narrative }
}
