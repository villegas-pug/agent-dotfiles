// Panel expandido, adaptado al ancho disponible y con el mismo marco que GitFlow.
import type { EngineInterface } from 'claude-code'
import type { Actions } from '../actions'
import { VERSION } from '../runtime'
import {
  getBusy, getConfirm, getCurrent, getDrift, getNotice, getNow, getPreview, getRows, getSelected, getView,
} from '../state'
import type { Palette } from './palette'
import { banner, editView, footer, header, listView, previewView, type Ctx, type Ui, type Vm } from './sections'

/** Ancho útil dentro del marco: borde (2) + padding (4) cuando hay sitio para el marco. */
export function innerWidth(bodyColumns: number): { inner: number; isFramed: boolean } {
  const isFramed = bodyColumns >= 44
  return { inner: Math.max(10, isFramed ? bodyColumns - 6 : bodyColumns), isFramed }
}

/** Lee todos los átomos del dibujo (leer durante el dibujo suscribe el redibujado). */
async function loadViewModel($: EngineInterface): Promise<{ vm: Vm; view: 'list' | 'preview' | 'edit' }> {
  const [rows, selected, drift, preview, confirm, notice, busy, current, now, view] = await Promise.all([
    getRows($), getSelected($), getDrift($), getPreview($), getConfirm($), getNotice($), getBusy($), getCurrent($), getNow($), getView($),
  ])
  return { vm: { rows, selected, drift, preview, confirm, notice, busy, current, now }, view }
}

export async function renderPane($: EngineInterface, ui: Ui, bodyColumns: number, p: Palette, act: Actions, projectLabel: string) {
  const { Box } = ui
  const { vm, view } = await loadViewModel($)
  const { inner, isFramed } = innerWidth(bodyColumns)
  const ctx: Ctx = { ui, p, vm, act, inner, projectLabel, version: VERSION }
  // Sin borrador no hay nada que previsualizar: se vuelve a la lista.
  const body = view === 'edit' && vm.preview ? editView(ctx) : view === 'preview' && vm.preview ? previewView(ctx) : listView(ctx)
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
        {banner(ctx)}
      </Box>
      {footer(ctx)}
    </Box>
  )
}
