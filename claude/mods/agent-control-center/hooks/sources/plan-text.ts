// Texto completo del plan de un diálogo `planApproval` de Claude, leído de su transcripción nativa
// (`~/.claude/projects/<proyecto>/<sesión>.jsonl`). Solo lectura; una sola lectura por solicitud.
import type { EngineInterface } from 'claude-code'
import type { AgentView, InboxRequest } from '../../types'
import { claudePlanEntries, isSafeId } from '../domain/transcript'
import type { Runtime } from '../runtime'
import { joinPath } from '../util'
import { listDir, readText, readTail } from './files'

const MAX_TRANSCRIPT = 4 * 1024 * 1024

/** Plan de un `planApproval` por id de solicitud; null = ya se intentó y no hay texto. */
export type PlanTextCache = Map<string, string | null>

/** Transcripción de Claude: `~/.claude/projects/<proyecto>/<id>.jsonl`. */
async function claudeTranscript($: EngineInterface, rt: Runtime, session: string): Promise<string | null> {
  if (!isSafeId(session) || !rt.claudeDir) return null
  const projects = joinPath(rt.claudeDir, 'projects')
  for (const entry of await listDir($, projects)) {
    if (entry.kind !== 'dir') continue
    const path = joinPath(projects, entry.name, `${session}.jsonl`)
    try {
      if (await $.fs.exists(path)) return path
    } catch {
      // Sigue buscando.
    }
  }
  return null
}

/** Lee un archivo de plan solo si está dentro de `~/.claude/plans` (ruta real resuelta). */
async function readPlanFile($: EngineInterface, rt: Runtime, file: string): Promise<string | null> {
  if (!rt.claudeDir) return null
  try {
    const base = (await $.fs.stat(joinPath(rt.claudeDir, 'plans'), { resolve: true })).realPath
    const target = (await $.fs.stat(file, { resolve: true })).realPath
    if (!base || !target) return null
    const norm = (path: string) => path.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
    if (!norm(target).startsWith(`${norm(base)}/`)) return null
    return await readText($, target)
  } catch {
    return null
  }
}

/** Último plan de `ExitPlanMode` en la transcripción de una sesión de Claude. */
async function latestClaudePlan($: EngineInterface, rt: Runtime, session: string): Promise<string | null> {
  const path = await claudeTranscript($, rt, session)
  const text = path ? await readTail($, path, MAX_TRANSCRIPT) : null
  const last = text ? claudePlanEntries(text).at(-1) : undefined
  if (!last) return null
  return 'plan' in last ? last.plan : await readPlanFile($, rt, last.file)
}

/**
 * Adjunta a cada solicitud de aprobación de plan de Claude el texto completo del plan. Si la transcripción
 * aún no lo trae, la interfaz usa el texto del diálogo.
 */
export async function attachPlanTexts(
  $: EngineInterface,
  rt: Runtime,
  cache: PlanTextCache,
  requests: readonly InboxRequest[],
  views: readonly AgentView[],
): Promise<InboxRequest[]> {
  const live = new Set(requests.map(request => request.id))
  for (const id of [...cache.keys()]) if (!live.has(id)) cache.delete(id)
  const result: InboxRequest[] = []
  for (const request of requests) {
    if (request.kind !== 'planApproval' || request.harness !== 'claude') {
      result.push(request)
      continue
    }
    if (!cache.has(request.id)) {
      const session = views.find(view => view.live.terminalId === request.terminalId)?.live.session
      try {
        cache.set(request.id, session ? await latestClaudePlan($, rt, session) : null)
      } catch {
        cache.set(request.id, null)
      }
    }
    result.push({ ...request, plan: cache.get(request.id) ?? null })
  }
  return result
}
