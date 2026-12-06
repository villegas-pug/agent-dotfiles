// Planes en disco (<raíz>/plans/<terminal>.json) y su detección al completarse turnos (no en cada sondeo).
import type { EngineInterface } from 'claude-code'
import type { AgentView, PlanDoc, PlanStatus } from '../../types'
import { envelope } from '../domain/contract'
import { claudePlanEntries, exportMarkdown, ingestVersion, markedBlock, REVIEW_EVENT, reviewDoc, safeName, type Seed } from '../domain/plans'
import { readLogs } from '../herdr/comms'
import type { Runtime } from '../runtime'
import { joinPath, sha256 } from '../util'
import { recordActivity } from './activity'
import { listDir, readJson, readTail, readText, writeJson } from './files'
import { claudeTranscript } from './inference'

/** Último `completion_seq` escaneado por terminal. */
export type PlanScanCache = Map<string, number | null>

const MAX_TRANSCRIPT = 4 * 1024 * 1024

function planPath(root: string, key: string): string {
  return joinPath(root, 'plans', `${safeName(key)}.json`)
}

export async function loadPlan($: EngineInterface, root: string, key: string): Promise<PlanDoc | null> {
  return readJson<PlanDoc>($, planPath(root, key))
}

export async function listPlans($: EngineInterface, root: string): Promise<PlanDoc[]> {
  const docs: PlanDoc[] = []
  for (const entry of await listDir($, joinPath(root, 'plans'))) {
    if (!entry.name.endsWith('.json')) continue
    const doc = await readJson<PlanDoc>($, joinPath(root, 'plans', entry.name))
    if (doc && Array.isArray(doc.versions)) docs.push(doc)
  }
  const latest = (doc: PlanDoc) => doc.versions[doc.versions.length - 1]?.ts ?? 0
  return docs.sort((a, b) => latest(b) - latest(a))
}

async function ingest($: EngineInterface, root: string, seed: Seed, content: string, source: string): Promise<void> {
  const hash = (await sha256(content.trim())).slice(0, 20)
  const now = await $.clock.now()
  const doc = ingestVersion(await loadPlan($, root, seed.key), seed, content, source, hash, now)
  if (!doc) return
  await writeJson($, planPath(root, doc.key), doc)
  await recordActivity($, root, [envelope('plan', 'plan_detected', doc.agent, { version: doc.versions.length, source }, now)])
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

/** Detecta planes nuevos de los agentes que acaban de completar un turno. */
export async function scanPlans($: EngineInterface, rt: Runtime, cache: PlanScanCache, views: readonly AgentView[]): Promise<void> {
  for (const view of views) {
    const key = view.live.terminalId
    if (!key || view.isHost) continue
    if (cache.has(key) && cache.get(key) === view.live.completionSeq) continue
    if (view.live.status !== 'idle' && view.live.status !== 'done') continue
    cache.set(key, view.live.completionSeq)
    const seed: Seed = { key, agent: view.name, harness: view.harness, model: view.model.value, task: view.task }
    if (view.harness === 'claude' && view.live.session) {
      const path = await claudeTranscript($, rt, view.live.session)
      const text = path ? await readTail($, path, MAX_TRANSCRIPT) : null
      if (text) {
        for (const entry of claudePlanEntries(text)) {
          const content = 'plan' in entry ? entry.plan : await readPlanFile($, rt, entry.file)
          if (content) await ingest($, rt.root, seed, content, 'claude_exit_plan_mode')
        }
      }
    }
    if (view.mode.value === 'Plan') {
      const logs = await readLogs($, view.live.paneId, 400)
      const block = logs.isOk ? markedBlock(logs.value) : null
      if (block) await ingest($, rt.root, seed, block, 'acc_plan_block')
    }
  }
}

/** Registra la revisión del usuario. No envía nada al agente ni toca permisos. */
export async function reviewPlan($: EngineInterface, root: string, key: string, status: PlanStatus, comment: string | null): Promise<PlanDoc | null> {
  const doc = await loadPlan($, root, key)
  if (!doc) return null
  const now = await $.clock.now()
  const next = reviewDoc(doc, status, comment, now)
  await writeJson($, planPath(root, key), next)
  await recordActivity($, root, [envelope('decision', REVIEW_EVENT[status], doc.agent, { version: doc.versions.length, comment }, now)])
  return next
}

/** Exporta la última versión a Markdown dentro de la raíz de estado y devuelve la ruta. */
export async function exportPlan($: EngineInterface, root: string, key: string): Promise<string | null> {
  const doc = await loadPlan($, root, key)
  const text = doc ? exportMarkdown(doc) : null
  if (!doc || !text) return null
  const path = joinPath(root, 'exports', `${safeName(doc.agent)}-plan-v${doc.versions.length}.md`)
  await $.fs.write(path, text)
  return path
}
