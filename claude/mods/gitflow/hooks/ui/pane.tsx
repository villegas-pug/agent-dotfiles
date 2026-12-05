// Modo expandido: panel completo, adaptado al ancho disponible.
import type { EngineInterface } from 'claude-code'
import type { Actions } from '../actions'
import { VERSION } from '../runtime'
import { loadViewModel } from './model'
import type { Palette } from './palette'
import {
  actionsRow,
  diffView,
  divider,
  editView,
  filesView,
  footer,
  header,
  remoteSync,
  repoInfo,
  suggestedCommit,
  workingTree,
  type Ctx,
  type Ui,
} from './sections'

/** Ancho útil dentro del marco: borde (2) + padding (4) cuando hay sitio para el marco. */
export function innerWidth(bodyColumns: number): { inner: number; isFramed: boolean } {
  const isFramed = bodyColumns >= 44
  return { inner: Math.max(10, isFramed ? bodyColumns - 6 : bodyColumns), isFramed }
}

export async function renderPane($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions) {
  const { Box, Text } = ui
  const vm = await loadViewModel($)
  if (!vm) {
    return (
      <Box flexDirection="column">
        <Text color={p.accent} bold>◆ GitFlow</Text>
        <Text color={p.muted}>No Git repository in this session's folder.</Text>
      </Box>
    )
  }
  const { inner, isFramed } = innerWidth(bodyColumns)
  const ctx: Ctx = { ui, p, vm, act, inner, version: VERSION }

  const body =
    vm.view === 'files' ? filesView(ctx)
      : vm.view === 'diff' ? diffView(ctx)
        : vm.view === 'edit' ? editView(ctx)
          : (
            <Box flexDirection="column" gap={1}>
              {repoInfo(ctx)}
              {divider(ctx)}
              {workingTree(ctx)}
              {divider(ctx)}
              {remoteSync(ctx)}
              {suggestedCommit(ctx)}
              {actionsRow(ctx)}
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
        {body}
      </Box>
      {footer(ctx)}
    </Box>
  )
}
