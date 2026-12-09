// Checkpoint automático: un puntero de recuperación, no un resumen. Es determinista (sin IA) y solo
// escribe cuando algo cambió. Recuperar la conversación completa es trabajo de /resume (nativo).
import type { EngineInterface } from 'claude-code'
import type { Handoff } from '../types'
import type { GitState } from './git/snapshot'
import { readMessages, redactSections } from './build'
import { extractFacts, factSections } from './extract/facts'
import { readGitState } from './git/snapshot'
import type { Runtime } from './runtime'
import { CHECKPOINT_ID, writeHandoff } from './store/handoffs'
import { hashText } from './util'

export type CheckpointMemo = { tuple: string | null }

const KEPT = new Set(['plan', 'files', 'repo'])

/** Devuelve el estado Git leído (para reutilizarlo sin otro proceso) y si se escribió el archivo. */
export type CheckpointResult = { git: GitState | null; wrote: boolean }

export async function saveCheckpoint($: EngineInterface, rt: Runtime, memo: CheckpointMemo): Promise<CheckpointResult | null> {
  const project = rt.project
  if (!project || (await $.session.turns()) === 0) return null
  const git = await readGitState($, rt.cwd)
  const facts = extractFacts(await readMessages($), git?.root ?? rt.cwd)
  const sessionId = await $.session.id()
  const tuple = hashText(JSON.stringify([sessionId, git?.branch ?? null, git?.head ?? null, facts.files, facts.plan?.path ?? null]))
  if (tuple === memo.tuple) return { git, wrote: false }

  const redacted = await redactSections($, 'Auto checkpoint', factSections(facts, git).filter(section => KEPT.has(section.id)))
  const now = await $.clock.now()
  const handoff: Handoff = {
    meta: {
      v: 1,
      id: CHECKPOINT_ID,
      name: 'Auto checkpoint',
      project,
      status: 'checkpoint',
      createdAt: now,
      updatedAt: now,
      sessionId,
      model: await $.session.model(),
      git: { branch: git?.branch ?? null, head: git?.head ?? null, dirty: git?.dirty ?? [] },
      files: facts.files,
      source: 'deterministic',
    },
    sections: redacted.sections,
  }
  await writeHandoff($, handoff, rt.options.maxPerProject)
  memo.tuple = tuple
  return { git, wrote: true }
}
