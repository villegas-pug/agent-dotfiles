// Intenciones del usuario (clics): abrir/cerrar panel, seleccionar, ver diff, sugerir, confirmar y ejecutar.
// Ninguna operación que modifique el repositorio corre sin pasar por requestAction → confirmAction.
import type { EngineInterface, UiOpenResult, VcsDiffFile } from 'claude-code'
import type { GitAction, RepoSnapshot } from '../types'
import { heuristicMessage, suggest, diffKeyOf } from './ai/suggest'
import { evaluate } from './domain/recommend'
import { isSensitive } from './domain/sensitive'
import { discardTargets, executeAction, selectedFiles } from './git/operations'
import { runGit } from './git/run'
import type { Monitor } from './monitor'
import { PANE_ID, type Runtime } from './runtime'
import { getConfirm, getNotice, getDraft, getIsGenerating, getIsPaneOpen, getSnapshot, getSuggestion, getToggled, setBusy, setConfirm, setDiff, setDiffKey, setDraft, setIsGenerating, setIsPaneOpen, setNotice, setSuggestion, setToggled, setView } from './state'

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Divide la salida de `git diff` en archivos con sus conteos. */
export function splitUnifiedDiff(output: string): VcsDiffFile[] {
  const files: VcsDiffFile[] = []
  for (const chunk of output.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk)
    if (!header) continue
    const hunkStart = chunk.search(/^@@/m)
    const patch = hunkStart >= 0 ? chunk.slice(hunkStart) : ''
    let added = 0
    let removed = 0
    for (const line of patch.split('\n')) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
    files.push({
      path: header[2] ?? '',
      renamedFrom: header[1] !== header[2] ? header[1] ?? null : null,
      added,
      removed,
      isBinary: /^Binary files /m.test(chunk),
      isUntracked: false,
      ...(patch ? { patch } : {}),
    })
  }
  return files
}

export function createActions($: EngineInterface, rt: Runtime, monitor: Monitor) {
  let keyTimer: ReturnType<typeof $.clock.after> | null = null

  async function snapshot(): Promise<RepoSnapshot | null> {
    return getSnapshot($)
  }

  async function selection(): Promise<{ snap: RepoSnapshot; files: ReturnType<typeof selectedFiles> } | null> {
    const snap = await snapshot()
    if (!snap) return null
    return { snap, files: selectedFiles(snap, await getToggled($)) }
  }

  /** Diff de las rutas dadas: primero la integración nativa ($.vcs.diff), luego git directo. */
  async function loadDiff(paths: readonly string[]): Promise<VcsDiffFile[]> {
    const repo = rt.repo
    if (!repo || paths.length === 0) return []
    try {
      const native = await $.vcs.diff({ path: repo.root, vcs: 'git', base: 'head', paths })
      if (native.files) return [...native.files]
    } catch {
      // Se cae al diff de git.
    }
    const result = await runGit($, repo.root, ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--no-color', '--no-ext-diff', '--', ...paths], { isReadOnly: true })
    const files = result.isOk ? splitUnifiedDiff(result.stdout) : []
    const snap = await snapshot()
    for (const file of snap?.files ?? []) {
      if (file.isUntracked && paths.includes(file.path)) {
        files.push({ path: file.path, renamedFrom: null, added: 0, removed: 0, isBinary: false, isUntracked: true })
      }
    }
    return files
  }

  /** Sugerencia para la selección actual. Solo invoca la IA si el diff no está en caché o si se fuerza. */
  async function ensureSuggestion(force: boolean): Promise<void> {
    if (await getIsGenerating($)) return
    const current = await selection()
    if (!current || current.files.length === 0) return
    await setIsGenerating($, () => true)
    try {
      const diff = await loadDiff(current.files.map(file => file.path))
      const key = diffKeyOf(diff)
      await setDiffKey($, () => key)
      const existing = await getSuggestion($)
      if (!force && existing?.key === key) return
      const next = await suggest($, {
        files: current.files,
        diff,
        language: rt.options.language,
        isAiEnabled: rt.options.isAiEnabled,
        force,
      })
      await setSuggestion($, () => next)
      await setDraft($, () => null)
    } finally {
      await setIsGenerating($, () => false)
    }
  }

  /**
   * Tras un cambio en el working tree con el panel abierto: recalcula la clave del diff (para marcar
   * la sugerencia de IA como desactualizada) y renueva gratis la heurística. Nunca llama a la IA.
   */
  function scheduleDiffKey(): void {
    keyTimer?.cancel()
    keyTimer = $.clock.after(1_500, () => void refreshDiffKey().catch(() => undefined))
  }

  async function refreshDiffKey(): Promise<void> {
    if (!(await getIsPaneOpen($))) return
    const current = await selection()
    if (!current) return
    if (current.files.length === 0) {
      await setDiffKey($, () => null)
      return
    }
    const key = diffKeyOf(await loadDiff(current.files.map(file => file.path)))
    await setDiffKey($, () => key)
    const existing = await getSuggestion($)
    if (!existing || existing.source === 'heuristic') {
      const message = heuristicMessage(current.files, rt.options.language)
      await setSuggestion($, () => ({ key, message, source: 'heuristic' as const }))
    }
  }

  /**
   * Registra el resultado de abrir el panel. La llamada a $.ui.open la hace el handler del clic o del
   * comando con su propio $, para que el motor la atribuya al usuario y la coloque a cualquier ancho.
   */
  async function afterOpen(placed: UiOpenResult): Promise<boolean> {
    if (!placed.isPlaced) {
      $.ui.toast(`GitFlow: the panel can't be placed here (${placed.reason})`)
      return false
    }
    await setIsPaneOpen($, () => true)
    await setView($, () => 'summary' as const)
    // La única invocación automática de la IA: al abrir el panel y solo si no hay sugerencia válida.
    void ensureSuggestion(false).catch(() => undefined)
    return true
  }

  async function closePane(): Promise<void> {
    await setIsPaneOpen($, () => false)
    await setConfirm($, () => null)
    await $.ui.close({ id: PANE_ID })
  }

  async function markClosed(): Promise<void> {
    await setIsPaneOpen($, () => false)
    await setConfirm($, () => null)
  }

  async function toggleFile(path: string): Promise<void> {
    await setToggled($, list => (list.includes(path) ? list.filter(item => item !== path) : [...list, path]))
    scheduleDiffKey()
  }

  async function openFileDiff(path: string): Promise<void> {
    await setView($, () => 'diff' as const)
    await setDiff($, () => ({ path, patch: null, note: 'Loading diff…' }))
    const [file] = await loadDiff([path])
    let patch = file?.patch ?? null
    let note: string | null = null
    if (!patch && file?.isUntracked && rt.repo) {
      try {
        const text = await $.fs.read(`${rt.repo.root}/${path}`)
        const lines = text.split(/\r?\n/).slice(0, 400)
        patch = `@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}`
      } catch {
        note = 'New file (not readable as text)'
      }
    }
    if (!patch && !note) note = file?.isBinary ? 'Binary file' : 'No textual changes'
    await setDiff($, () => ({ path, patch, note }))
  }

  async function showView(view: 'summary' | 'files' | 'edit'): Promise<void> {
    await setView($, () => view)
  }

  async function saveDraft(value: string): Promise<void> {
    const text = value.trim()
    await setDraft($, () => (text ? text : null))
    await setView($, () => 'summary' as const)
  }

  /**
   * Primer paso de la aprobación: describe exactamente lo que se va a ejecutar.
   * `paths`: discard de archivos concretos (la casilla ↺ de la vista de archivos).
   */
  async function requestAction(action: GitAction, paths?: readonly string[]): Promise<void> {
    const current = await selection()
    if (!current) return
    const { snap, files } = current
    const targets = discardTargets(snap, await getToggled($), paths)
    const undoSha = (await getNotice($))?.undoSha
    const gate = action === 'undo' && !undoSha
      ? { isEnabled: false as const, reason: 'Nothing to undo' }
      : evaluate(snap, files.length, targets.length).gates[action]
    if (!gate.isEnabled) {
      await setNotice($, () => ({ tone: 'warning' as const, text: gate.reason }))
      return
    }
    const message = (await getDraft($)) ?? (await getSuggestion($))?.message ?? heuristicMessage(files, rt.options.language)
    const target = snap.upstream ?? `${snap.remote}/${snap.branch}`
    const summary = {
      pull: `Pull ${plural(snap.behind, 'commit')} from ${target} (fast-forward only)`,
      commit: `Commit ${plural(files.length, 'file')}: "${message}"`,
      push: `Push ${plural(snap.ahead, 'commit')} → ${target}`,
      publish: `Publish ${snap.branch} → ${snap.remote} and track it`,
      commitPush: `Commit ${plural(files.length, 'file')} and push → ${target}: "${message}"`,
      discard: `Discard changes in ${plural(targets.length, 'file')} (${targets.slice(0, 3).map(file => file.path).join(', ')}${targets.length > 3 ? ', …' : ''}) back to HEAD`,
      undo: `Re-apply the changes saved in backup ${undoSha?.slice(0, 7) ?? ''}`,
    }[action]

    const warnings: string[] = []
    if (action === 'discard') warnings.push('their uncommitted edits are replaced by HEAD; a backup is kept in git stash and new files are kept')
    if (action === 'undo') warnings.push('the backup is applied on top of your current files')
    if (snap.hookSource && action !== 'discard' && action !== 'undo') warnings.push(`repo hooks (${snap.hookSource}) will NOT run`)
    const sensitive = (action === 'commit' || action === 'commitPush') ? files.filter(file => isSensitive(file.path)) : []
    if (sensitive.length > 0) warnings.push(`includes sensitive ${sensitive.map(file => file.path).join(', ')}`)

    // El aviso guarda el sha de Undo: se conserva al confirmar un undo (un Cancel no lo pierde).
    if (action !== 'undo') await setNotice($, () => null)
    await setConfirm($, () => ({
      action,
      summary,
      warning: warnings.length ? warnings.join(' · ') : null,
      step: 1 as const,
      ...(action === 'discard' ? { paths: targets.map(file => file.path) } : {}),
      ...(action === 'undo' && undoSha ? { sha: undoSha } : {}),
    }))
    // La fila de confirmación vive en el resumen: el ↺ por archivo se pulsa desde la vista de archivos.
    if (paths) await setView($, () => 'summary' as const)
  }

  async function cancelAction(): Promise<void> {
    await setConfirm($, () => null)
  }

  /** Segundo paso (y tercero si hay advertencias): ejecución real. */
  async function confirmAction(): Promise<void> {
    const pending = await getConfirm($)
    if (!pending || !rt.repo) return
    if (pending.warning && pending.step === 1) {
      await setConfirm($, () => ({ ...pending, step: 2 as const }))
      return
    }
    await setConfirm($, () => null)
    const labels = { pull: 'Pulling…', commit: 'Committing…', push: 'Pushing…', publish: 'Publishing…', commitPush: 'Committing & pushing…', discard: 'Backing up and discarding…', undo: 'Restoring backup…' }
    await setBusy($, () => ({ action: pending.action, label: labels[pending.action] }))
    try {
      const toggled = await getToggled($)
      const current = await selection()
      const message = (await getDraft($)) ?? (await getSuggestion($))?.message
        ?? heuristicMessage(current?.files ?? [], rt.options.language)
      const result = await executeAction($, rt.repo, pending.action, {
        message,
        toggled,
        now: await $.clock.now(),
        ...(pending.paths ? { paths: pending.paths } : {}),
        ...(pending.sha ? { sha: pending.sha } : {}),
      })
      await setNotice($, () => ({
        tone: result.isOk ? 'success' as const : 'error' as const,
        text: result.text,
        ...(result.undoSha ? { undoSha: result.undoSha } : {}),
      }))
      $.ui.toast(`GitFlow: ${result.isOk ? '✔' : '✖'} ${result.text}`, { place: 'bar', key: 'gitflow-result' })
      if (result.isOk && (pending.action === 'commit' || pending.action === 'commitPush')) {
        await setDraft($, () => null)
        await setSuggestion($, () => null)
        await setToggled($, () => [])
      }
    } finally {
      await setBusy($, () => null)
      await monitor.refresh()
    }
  }

  async function fetchManually(): Promise<void> {
    await setBusy($, () => ({ action: 'fetch' as const, label: 'Fetching…' }))
    try {
      await monitor.fetchNow()
    } finally {
      await setBusy($, () => null)
    }
  }

  return {
    afterOpen,
    closePane,
    markClosed,
    toggleFile,
    openFileDiff,
    showView,
    saveDraft,
    requestAction,
    cancelAction,
    confirmAction,
    fetchManually,
    regenerate: () => ensureSuggestion(true),
    scheduleDiffKey,
  }
}

export type Actions = ReturnType<typeof createActions>
