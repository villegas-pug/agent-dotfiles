// Construcción del handoff: hechos deterministas + (opcional) narrativa de Haiku.
// Devuelve el borrador y un aviso si hubo que degradar a solo-determinista.
import type { EngineInterface } from 'claude-code'
import type { Handoff, HandoffMeta, Section } from '../types'
import { buildDigest } from './extract/digest'
import { extractFacts, factSections, type MessageLike } from './extract/facts'
import { readGitState } from './git/snapshot'
import type { Runtime } from './runtime'
import { freeId } from './store/handoffs'
import { SECTION_ORDER, makeSection, parseBody, renderBody } from './store/format'
import { narrativeSections, NARRATIVE, summarize } from './summarize/haiku'
import { slug, clip } from './util'

export type Built = { handoff: Handoff; warning: string | null }

const NARRATIVE_IDS = new Set<string>(NARRATIVE)

/** Orden canónico; las secciones «custom» (añadidas a mano) quedan al final. */
export function orderSections(sections: readonly Section[]): Section[] {
  const rank = (section: Section) => (section.id === 'custom' ? SECTION_ORDER.length : SECTION_ORDER.indexOf(section.id))
  return [...sections].sort((a, b) => rank(a) - rank(b))
}

/** Nombre sin IA: las primeras palabras de la petición inicial. */
function fallbackName(firstRequest: string | null): string {
  const words = (firstRequest ?? '').replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 5)
  return words.length > 0 ? clip(words.join(' '), 40) : 'handoff'
}

/** Enmascara credenciales en el texto completo (nombre y secciones) antes de guardarlo o enviarlo. */
export async function redactSections($: EngineInterface, name: string, sections: readonly Section[]): Promise<{ name: string; sections: Section[] }> {
  const text = renderBody(name, sections)
  // El motor rechaza textos de más de 100 000 caracteres; un handoff compacto nunca debería llegar.
  const safe = await $.session.redact(text.length > 90_000 ? text.slice(0, 90_000) : text)
  const parsed = parseBody(safe)
  return { name: parsed.name || name, sections: parsed.sections }
}

export async function readMessages($: EngineInterface): Promise<MessageLike[]> {
  const messages = await $.session.messages()
  return Array.isArray(messages) ? (messages as MessageLike[]) : []
}

/**
 * Crea un handoff nuevo, o actualiza `existing`: en ese caso solo se regeneran los hechos y se
 * conservan las secciones narrativas (posiblemente editadas por el usuario).
 */
export async function buildHandoff($: EngineInterface, rt: Runtime, existing?: Handoff): Promise<Built> {
  const project = rt.project
  if (!project) throw new Error('Project not detected yet')
  const messages = await readMessages($)
  const git = await readGitState($, rt.cwd)
  const facts = extractFacts(messages, git?.root ?? rt.cwd)
  const deterministic = factSections(facts, git)

  let narrative: Section[] = []
  let name = existing?.meta.name ?? fallbackName(facts.firstRequest)
  let source: HandoffMeta['source'] = existing?.meta.source ?? 'deterministic'
  let warning: string | null = null

  if (existing) {
    narrative = existing.sections.filter(section => NARRATIVE_IDS.has(section.id) || section.id === 'custom')
  } else if (rt.options.isAiEnabled && messages.length > 0) {
    const summary = await summarize($, buildDigest(messages, facts))
    if (summary.isOk) {
      narrative = narrativeSections(summary.narrative)
      if (summary.narrative.name) name = summary.narrative.name
      source = 'haiku'
    } else {
      warning = `${summary.reason}: saved verified facts only (no other model is used).`
    }
  }
  if (!narrative.some(section => section.id === 'objective') && facts.firstRequest) {
    narrative.unshift(makeSection('objective', `First request: ${clip(facts.firstRequest.replace(/\s+/g, ' '), 400)}`, 'verified'))
  }

  const now = await $.clock.now()
  const meta: HandoffMeta = {
    v: 1,
    id: existing?.meta.id ?? (await freeId($, project.key, slug(name))),
    name,
    project,
    status: 'ready',
    createdAt: existing?.meta.createdAt ?? now,
    updatedAt: now,
    sessionId: await $.session.id(),
    model: await $.session.model(),
    git: { branch: git?.branch ?? null, head: git?.head ?? null, dirty: git?.dirty ?? [] },
    files: facts.files,
    source,
  }
  return { handoff: { meta, sections: orderSections([...narrative, ...deterministic]) }, warning }
}
