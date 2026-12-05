// View-model: lee el estado (suscribiendo el dibujo) y deriva lo que la UI necesita. Nunca ejecuta git.
import type { EngineInterface } from 'claude-code'
import type { Busy, Confirm, DiffView, Notice, PaneView, RepoSnapshot, Suggestion, SyncStatus } from '../../types'
import { evaluate, type Plan } from '../domain/recommend'
import { countKinds } from '../git/parse'
import { discardTargets, selectedFiles } from '../git/operations'
import { getBusy, getConfirm, getDiff, getDiffKey, getDraft, getFocusHint, getIsGenerating, getNotice, getNow, getSnapshot, getSuggestion, getSync, getToggled, getView } from '../state'

export type ViewModel = {
  snap: RepoSnapshot
  counts: ReturnType<typeof countKinds>
  selectedCount: number
  toggled: string[]
  plan: Plan
  sync: SyncStatus
  suggestion: Suggestion | null
  message: string | null
  isStale: boolean
  isGenerating: boolean
  isEdited: boolean
  busy: Busy
  confirm: Confirm
  notice: Notice
  view: PaneView
  diff: DiffView
  focusKey: string | null
  now: number
}

export async function loadViewModel($: EngineInterface): Promise<ViewModel | null> {
  const snap = await getSnapshot($)
  if (!snap) return null
  const toggled = await getToggled($)
  const selectedCount = selectedFiles(snap, toggled).length
  const suggestion = await getSuggestion($)
  const draft = await getDraft($)
  const diffKey = await getDiffKey($)
  const sync = await getSync($)
  const now = Math.max(await getNow($), sync.lastFetchAt ?? 0)
  return {
    snap,
    counts: countKinds(snap.files),
    selectedCount,
    toggled,
    plan: evaluate(snap, selectedCount, discardTargets(snap, toggled).length),
    sync,
    suggestion,
    message: draft ?? suggestion?.message ?? null,
    isStale: Boolean(suggestion && diffKey && suggestion.key !== diffKey && !draft),
    isGenerating: await getIsGenerating($),
    isEdited: draft !== null,
    busy: await getBusy($),
    confirm: await getConfirm($),
    notice: await getNotice($),
    view: await getView($),
    diff: await getDiff($),
    focusKey: await getFocusHint($),
    now,
  }
}
