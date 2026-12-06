// Divulgación progresiva: secciones plegables del detalle y el grupo «Metadata unavailable».
// Todo nace colapsado; el estado de cada sección vive en `paneUi.sections` (clave `tab:sección`).
import type { FieldGroup } from '../domain/agent-list'
import { clip, padEnd } from '../util'
import { later, type Ctx, type Tree } from './sections'

export const isSectionOpen = (ctx: Ctx, id: string): boolean => ctx.pui.sections[id] === true

/** Cabecera plegable: `▸ Título   resumen` (abre y cierra con un clic). */
export function section(ctx: Ctx, id: string, title: string, summary: string, rows: Tree[], width: number): Tree {
  const { Box, Text, Button } = ctx.ui
  const { p, fx } = ctx
  const isOpen = isSectionOpen(ctx, id)
  const titleWidth = Math.min(32, Math.max(14, Math.floor(width * 0.45)))
  return (
    <Box flexDirection="column">
      <Button key={`sec:${id}`} plain onPress={later(() => fx.ui.toggleSection(id))}>
        <Text wrap="truncate-end">
          <Text color={p.accent}>{isOpen ? '▾ ' : '▸ '}</Text>
          <Text color={p.text}>{padEnd(title, titleWidth)}</Text>
          {isOpen ? null : <Text color={p.muted}>{` ${clip(summary, Math.max(4, width - titleWidth - 4))}`}</Text>}
        </Text>
      </Button>
      {isOpen ? rows : null}
    </Box>
  )
}

/** Fila de un campo conocido con su procedencia atenuada. */
export function fieldRow(ctx: Ctx, name: string, value: string, provenance: string | null, width: number): Tree {
  const { Text } = ctx.ui
  const { p } = ctx
  return (
    <Text wrap="truncate-end">
      <Text color={p.muted}>{`  ${padEnd(name, 10)} `}</Text>
      <Text color={p.text}>{clip(value, Math.max(8, width - 18))}</Text>
      {provenance ? <Text color={p.muted} dimColor>{`  ${provenance}`}</Text> : null}
    </Text>
  )
}

/** Secciones de un agente (o de cualquier ficha con grupos): solo las que tienen datos. */
export function groupSections(ctx: Ctx, tab: string, groups: readonly FieldGroup[], width: number): Tree[] {
  return groups.map(group => section(
    ctx,
    `${tab}:${group.id}`,
    group.title,
    group.summary,
    group.rows.map(row => fieldRow(ctx, row.name, row.value, row.provenance, width)),
    width,
  ))
}

/** Los campos desconocidos, agrupados bajo una sola cabecera; al abrirla se listan con `?` (nada se inventa). */
export function metadataUnavailable(ctx: Ctx, tab: string, names: readonly string[], width: number): Tree {
  if (names.length === 0) return null
  return section(
    ctx,
    `${tab}:unavailable`,
    `Metadata unavailable (${names.length})`,
    names.join(' · '),
    names.map(name => fieldRow(ctx, name, '?', '?', width)),
    width,
  )
}
