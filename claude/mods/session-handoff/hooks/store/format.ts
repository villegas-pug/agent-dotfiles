// Formato del handoff: Markdown legible y editable a mano, con los metadatos en un comentario HTML.
import type { Handoff, HandoffMeta, Provenance, Section, SectionId } from '../../types'
import { clip } from '../util'

export const TITLES: Record<Exclude<SectionId, 'custom'>, string> = {
  objective: 'Objective',
  state: 'Current state',
  requirements: 'Requirements & constraints',
  approvedDecisions: 'Approved decisions',
  decisions: 'Decisions',
  plan: 'Approved plan',
  files: 'Files',
  tasks: 'Tasks',
  tests: 'Tests run',
  risks: 'Errors & risks',
  next: 'Next steps',
  repo: 'Repository',
}

export const SECTION_ORDER = Object.keys(TITLES) as Exclude<SectionId, 'custom'>[]

const ID_BY_TITLE = new Map<string, SectionId>(Object.entries(TITLES).map(([id, title]) => [title.toLowerCase(), id as SectionId]))
const PROVENANCE = /^(verified|approved|inferred)$/
const MODEL_LIMIT = 8_000
const META = /^<!-- handoff (.*) -->\s*/

export function makeSection(id: Exclude<SectionId, 'custom'>, body: string, provenance: Provenance): Section {
  return { id, title: TITLES[id], body: body.trim(), provenance }
}

/** Texto editable: «# nombre» y una sección «## Título · procedencia» por bloque. */
export function renderBody(name: string, sections: readonly Section[]): string {
  const blocks = sections.filter(section => section.body.trim() !== '').map(section => `## ${section.title} · ${section.provenance}\n${section.body.trim()}`)
  return `# ${name.trim() || 'handoff'}\n\n${blocks.join('\n\n')}\n`
}

/** Inverso de renderBody; tolera ediciones a mano (títulos nuevos pasan a «custom»). */
export function parseBody(text: string): { name: string; sections: Section[] } {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let name = ''
  const sections: Section[] = []
  let current: { title: string; provenance: Provenance; body: string[] } | null = null
  const flush = () => {
    if (!current) return
    const body = current.body.join('\n').trim()
    if (body) {
      const id = ID_BY_TITLE.get(current.title.toLowerCase()) ?? 'custom'
      sections.push({ id, title: current.title, body, provenance: current.provenance })
    }
    current = null
  }
  for (const line of lines) {
    const heading = /^## (.+)$/.exec(line)
    if (heading) {
      flush()
      const parts = (heading[1] ?? '').split(' · ')
      const last = parts[parts.length - 1]?.trim() ?? ''
      const hasProvenance = parts.length > 1 && PROVENANCE.test(last)
      current = {
        title: (hasProvenance ? parts.slice(0, -1).join(' · ') : (heading[1] ?? '')).trim(),
        provenance: hasProvenance ? (last as Provenance) : 'inferred',
        body: [],
      }
    } else if (current) {
      current.body.push(line)
    } else if (!name) {
      const title = /^# (.+)$/.exec(line)
      if (title) name = (title[1] ?? '').trim()
    }
  }
  flush()
  return { name, sections }
}

/** Elimina una sección del borrador por posición (el título se repite en secciones «custom»). */
export function removeSectionAt(text: string, index: number): string {
  const { name, sections } = parseBody(text)
  return renderBody(name, sections.filter((_, i) => i !== index))
}

export function renderFile(handoff: Handoff): string {
  // «>» escapado: el JSON nunca puede cerrar el comentario antes de tiempo.
  const json = JSON.stringify(handoff.meta).replace(/>/g, '\\u003e')
  return `<!-- handoff ${json} -->\n${renderBody(handoff.meta.name, handoff.sections)}`
}

export function parseFile(text: string): Handoff | null {
  const match = META.exec(text)
  if (!match) return null
  try {
    const meta = JSON.parse(match[1] ?? '') as HandoffMeta
    if (meta.v !== 1 || typeof meta.id !== 'string' || typeof meta.project?.key !== 'string') return null
    const { sections } = parseBody(text.slice(match[0].length))
    return { meta, sections }
  } catch {
    return null
  }
}

/** Texto que recibe la nueva sesión: sin metadatos y con el aviso de qué es verificado. */
export function renderForModel(handoff: Handoff): string {
  const { git } = handoff.meta
  const where = git.head ? `branch ${git.branch ?? '(detached)'} @ ${git.head.slice(0, 7)}` : 'no Git state recorded'
  const intro =
    `# Handoff: ${handoff.meta.name}\n` +
    `Context carried over from a previous session (${where}). Sections marked verified were read from the session; ` +
    `inferred ones may be wrong. Re-check the repository state before acting on it.\n\n`
  const body = handoff.sections.map(section => `## ${section.title} · ${section.provenance}\n${section.body}`).join('\n\n')
  return clip(intro + body, MODEL_LIMIT)
}
