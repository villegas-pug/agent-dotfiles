// Casos de uso del panel. La interfaz solo llama a estas funciones; nada de aquí modifica Git ni la
// sesión original sin que el usuario lo haya pedido.
import type { EngineInterface, UiOpenResult } from 'claude-code'
import type { Handoff, Preview } from '../types'
import { buildHandoff, orderSections, redactSections } from './build'
import type { CheckpointResult } from './checkpoint'
import { readGitState } from './git/snapshot'
import { validateGit } from './git/validate'
import { PANE_ID, type Runtime } from './runtime'
import {
  getConfirm, getPreview, getSelected, setBusy, setConfirm, setCurrent, setDrift, setIsPaneOpen, setNotice, setNow,
  setPreview, setRows, setSelected, setView,
} from './state'
import { deleteHandoff, handoffExists, handoffLabel, listHandoffs, readHandoff, toRow, writeHandoff } from './store/handoffs'
import { parseBody, removeSectionAt, renderBody, renderForModel } from './store/format'

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createActions($: EngineInterface, rt: Runtime) {
  type Tone = 'info' | 'success' | 'warning' | 'error'
  const notify = (tone: Tone, text: string) => setNotice($, () => ({ tone, text }))

  /** Ejecuta trabajo largo mostrando el estado y convirtiendo errores en un aviso. */
  async function withBusy(label: string, work: () => Promise<void>): Promise<void> {
    await setBusy($, () => label)
    try {
      await work()
    } catch (error) {
      await notify('error', reason(error))
    } finally {
      await setBusy($, () => null)
    }
  }

  /** Relee la lista del proyecto actual y la rama/HEAD vigentes (sin git por fila). */
  async function refresh(): Promise<void> {
    const project = rt.project
    if (!project) return
    const [metas, git, now] = await Promise.all([listHandoffs($, project.key), readGitState($, rt.cwd), $.clock.now()])
    await setRows($, () => metas.map(toRow))
    await setCurrent($, () => (git ? { branch: git.branch, head: git.head } : null))
    await setNow($, () => now)
    const selected = await getSelected($)
    if (selected && !metas.some(meta => meta.id === selected)) {
      await setSelected($, () => null)
      await setDrift($, () => null)
    }
  }

  /** Tras un turno: reutiliza el Git ya leído por el checkpoint y relee la lista solo si se escribió. */
  async function applyTurn(result: CheckpointResult | null): Promise<void> {
    if (!result) return
    await setCurrent($, () => (result.git ? { branch: result.git.branch, head: result.git.head } : null))
    if (result.wrote) await refresh()
  }

  async function afterOpen(placed: UiOpenResult): Promise<boolean> {
    if (!placed.isPlaced) {
      $.ui.toast(`Session Handoff: the panel can't be placed here (${placed.reason})`)
      return false
    }
    await setIsPaneOpen($, () => true)
    await setView($, () => 'list' as const)
    await setNotice($, () => null)
    await refresh()
    return true
  }

  async function closePane(): Promise<void> {
    await markClosed()
    await $.ui.close({ id: PANE_ID })
  }

  async function markClosed(): Promise<void> {
    await setIsPaneOpen($, () => false)
    await setConfirm($, () => null)
    await setPreview($, () => null)
  }

  /** Selecciona una fila y valida su estado Git contra el repositorio actual. */
  async function select(id: string): Promise<void> {
    const project = rt.project
    if (!project) return
    await setSelected($, () => id)
    await setConfirm($, () => null)
    await setDrift($, () => null)
    const handoff = await readHandoff($, project.key, id)
    if (!handoff || handoff.meta.status === 'checkpoint') return
    const drift = await validateGit($, rt.cwd, handoff.meta, await readGitState($, rt.cwd))
    if ((await getSelected($)) === id) await setDrift($, () => drift)
  }

  async function openPreviewOf(handoff: Handoff, isNew: boolean): Promise<void> {
    const redacted = await redactSections($, handoff.meta.name, handoff.sections)
    const draft = renderBody(redacted.name, redacted.sections)
    await setPreview($, () => ({ meta: { ...handoff.meta, name: redacted.name }, draft, original: draft, isNew }))
    await setView($, () => 'preview' as const)
  }

  /** Save: reúne hechos (y narrativa con Haiku si está activa) y abre el borrador para revisarlo. */
  async function startSave(): Promise<void> {
    await setNotice($, () => null)
    await withBusy(rt.options.isAiEnabled ? 'Summarizing with Haiku…' : 'Collecting facts…', async () => {
      const built = await buildHandoff($, rt)
      await openPreviewOf(built.handoff, true)
      if (built.warning) await notify('warning', built.warning)
    })
  }

  async function selectedHandoff(): Promise<Handoff | null> {
    const id = await getSelected($)
    return id && rt.project ? readHandoff($, rt.project.key, id) : null
  }

  /** Update: regenera solo los hechos del handoff seleccionado y conserva su narrativa. */
  async function startUpdate(): Promise<void> {
    await setNotice($, () => null)
    await withBusy('Refreshing facts…', async () => {
      const existing = await selectedHandoff()
      if (!existing || existing.meta.status === 'checkpoint') throw new Error('Select a saved handoff to update.')
      await openPreviewOf((await buildHandoff($, rt, existing)).handoff, false)
    })
  }

  async function openSelectedPreview(): Promise<void> {
    await setNotice($, () => null)
    await withBusy('Loading…', async () => {
      const handoff = await selectedHandoff()
      if (!handoff) throw new Error('Select a handoff first.')
      await openPreviewOf(handoff, false)
    })
  }

  const changePreview = (change: (preview: Preview) => Preview) => setPreview($, preview => (preview ? change(preview) : preview))

  async function setDraft(text: string): Promise<void> {
    await changePreview(preview => ({ ...preview, draft: text }))
  }
  async function removeSection(index: number): Promise<void> {
    await changePreview(preview => ({ ...preview, draft: removeSectionAt(preview.draft, index) }))
  }
  async function resetDraft(): Promise<void> {
    await changePreview(preview => ({ ...preview, draft: preview.original }))
  }
  async function showView(view: 'list' | 'preview' | 'edit'): Promise<void> {
    await setView($, () => view)
  }
  async function cancelPreview(): Promise<void> {
    await setPreview($, () => null)
    await setView($, () => 'list' as const)
  }

  /** Entrega el handoff a una sesión limpia; si el motor no lo permite, lo deja en el prompt. */
  async function continueWith(handoff: Handoff): Promise<void> {
    const text = renderForModel(handoff)
    try {
      await $.session.load({ messages: [{ role: 'user', text, toolUses: [] }] })
      await notify('success', 'New session started with the handoff. The previous one stays available in /resume.')
    } catch (error) {
      const filled = await $.prompt.fill({ text, mode: 'replace' })
      await notify(
        filled.isFilled ? 'info' : 'warning',
        filled.isFilled
          ? `Could not start a new session here (${reason(error)}). The handoff is in the prompt box: review it and press Enter.`
          : `Could not start a new session (${reason(error)}) nor fill the prompt. Use Preview and copy it.`,
      )
    }
  }

  /** Confirm del borrador: redacta, guarda y, si se pidió, continúa en una sesión nueva. */
  async function confirmSave(andContinue: boolean): Promise<void> {
    const preview = await getPreview($)
    if (!preview) return
    await withBusy('Saving…', async () => {
      const parsed = parseBody(preview.draft)
      if (parsed.sections.length === 0) throw new Error('Nothing to save: every section was removed.')
      const redacted = await redactSections($, parsed.name || preview.meta.name, orderSections(parsed.sections))
      const handoff: Handoff = {
        meta: { ...preview.meta, name: redacted.name, updatedAt: await $.clock.now() },
        sections: redacted.sections,
      }
      await writeHandoff($, handoff, rt.options.maxPerProject)
      // Se confirma en disco antes de dar el guardado por hecho: nunca un «Saved» sin archivo.
      if (!(await handoffExists($, handoff.meta.project.key, handoff.meta.id))) {
        throw new Error('The handoff could not be verified on disk; the draft was kept so you can retry.')
      }
      await setPreview($, () => null)
      await setView($, () => 'list' as const)
      await refresh()
      await setSelected($, () => handoff.meta.id)
      await notify('success', `Saved “${handoff.meta.name}” → ${handoffLabel(handoff.meta.project.key, handoff.meta.id)}`)
      if (andContinue) await continueWith(handoff)
    })
  }

  async function doResume(id: string): Promise<void> {
    const project = rt.project
    if (!project) return
    const handoff = await readHandoff($, project.key, id)
    if (!handoff) throw new Error('That handoff is not available for this project.')
    if (handoff.meta.status === 'checkpoint') {
      if (!handoff.meta.sessionId) throw new Error('The checkpoint has no session to resume.')
      await $.session.load({ id: handoff.meta.sessionId })
      return
    }
    await continueWith(handoff)
  }

  /** Resume: pide confirmar solo si hay algo que advertir (estado cambiado o conversación en curso). */
  async function requestResume(): Promise<void> {
    await setNotice($, () => null)
    await withBusy('Checking repository…', async () => {
      const handoff = await selectedHandoff()
      if (!handoff) throw new Error('Select a handoff first.')
      const isCheckpoint = handoff.meta.status === 'checkpoint'
      const drift = isCheckpoint ? { level: 'fresh' as const, notes: [] } : await validateGit($, rt.cwd, handoff.meta, await readGitState($, rt.cwd))
      await setDrift($, () => (isCheckpoint ? null : drift))
      const turns = await $.session.turns()
      if (drift.level === 'fresh' && turns === 0) return doResume(handoff.meta.id)
      const summary = [
        drift.level === 'fresh' ? null : `Repository ${drift.level}: revalidate before trusting this context.`,
        turns > 0 ? 'Starts a clean session; the current conversation stays available in /resume.' : null,
      ].filter(Boolean).join(' ')
      await setConfirm($, () => ({ kind: 'resume' as const, id: handoff.meta.id, summary, notes: drift.notes }))
    })
  }

  async function requestDelete(): Promise<void> {
    const handoff = await selectedHandoff()
    if (!handoff) return
    await setConfirm($, () => ({ kind: 'delete' as const, id: handoff.meta.id, summary: `Delete “${handoff.meta.name}”? This cannot be undone.`, notes: [] }))
  }

  async function confirmPending(): Promise<void> {
    const confirm = await getConfirm($)
    if (!confirm || !rt.project) return
    const project = rt.project
    await setConfirm($, () => null)
    await withBusy(confirm.kind === 'delete' ? 'Deleting…' : 'Resuming…', async () => {
      if (confirm.kind === 'delete') {
        await deleteHandoff($, project.key, confirm.id)
        await refresh()
        await notify('success', 'Handoff deleted.')
      } else {
        await doResume(confirm.id)
      }
    })
  }

  async function cancelConfirm(): Promise<void> {
    await setConfirm($, () => null)
  }

  /** Las acciones disparadas desde la interfaz muestran sus errores como aviso en vez de perderlos. */
  function safe<A extends unknown[]>(action: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
    return async (...args: A) => {
      try {
        await action(...args)
      } catch (error) {
        await notify('error', reason(error))
      }
    }
  }

  return {
    afterOpen, closePane, markClosed, refresh, applyTurn,
    select: safe(select),
    startSave: safe(startSave),
    startUpdate: safe(startUpdate),
    openSelectedPreview: safe(openSelectedPreview),
    setDraft: safe(setDraft),
    removeSection: safe(removeSection),
    resetDraft: safe(resetDraft),
    showView: safe(showView),
    cancelPreview: safe(cancelPreview),
    confirmSave: safe(confirmSave),
    requestResume: safe(requestResume),
    requestDelete: safe(requestDelete),
    confirmPending: safe(confirmPending),
    cancelConfirm: safe(cancelConfirm),
  }
}

export type Actions = ReturnType<typeof createActions>
