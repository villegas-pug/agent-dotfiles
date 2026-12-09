// Modo expandido: panel completo, adaptado al ancho disponible.
import type { EngineInterface } from 'claude-code'
import type { Actions } from '../actions'
import { VERSION } from '../runtime'
import { getBusy, getConflict, getDraft, getLogs, getNotice, getNow, getProject, getServices, getView } from '../state'
import type { Palette } from './palette'
import { conflictBanner, divider, editView, emptyState, footer, globalActions, header, logsView, noticeLine, reviewView, serviceRow, staleBanner, type Ctx, type Ui } from './sections'

/** Ancho útil dentro del marco: borde (2) + padding (4) cuando hay sitio para el marco. */
export function innerWidth(bodyColumns: number): { inner: number; isFramed: boolean } {
  const isFramed = bodyColumns >= 44
  return { inner: Math.max(10, isFramed ? bodyColumns - 6 : bodyColumns), isFramed }
}

export async function renderPane($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions, onExit: 'keep' | 'stop') {
  const { Box, Text } = ui
  const project = await getProject($)
  if (!project) {
    return (
      <Box flexDirection="column">
        <Text color={p.accent} bold>◆ Dev Servers</Text>
        <Text color={p.muted}>Starting…</Text>
      </Box>
    )
  }
  const view = await getView($)
  const { inner, isFramed } = innerWidth(bodyColumns)
  const ctx: Ctx = {
    ui,
    p,
    act,
    inner,
    version: VERSION,
    onExit,
    project,
    services: await getServices($),
    conflict: await getConflict($),
    notice: await getNotice($),
    busy: await getBusy($),
    now: await getNow($),
  }

  const body =
    view.name === 'review' ? reviewView(ctx, await getDraft($))
      : view.name === 'edit' ? editView(ctx, project.services.find(service => service.id === view.id))
        : view.name === 'logs' ? logsView(ctx, await getLogs($), project.services.find(service => service.id === view.id))
          : project.services.length === 0 ? emptyState(ctx)
            : (
              <Box flexDirection="column" gap={1}>
                {globalActions(ctx)}
                {divider(ctx)}
                {project.services.map(service => serviceRow(ctx, service))}
              </Box>
            )

  return (
    <Box flexDirection="column">
      {header(ctx)}
      <Box
        flexDirection="column"
        borderStyle={isFramed ? 'round' : undefined}
        borderColor={p.border}
        paddingX={isFramed ? 2 : 0}
        paddingY={isFramed ? 1 : 0}
        gap={1}
      >
        {view.name === 'services' ? staleBanner(ctx) : null}
        {conflictBanner(ctx)}
        {noticeLine(ctx)}
        {body}
      </Box>
      {footer(ctx)}
    </Box>
  )
}
