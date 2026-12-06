// Tokens de color semánticos (copiados de claude/mods/gitflow/hooks/ui/palette.ts para un aspecto
// coherente entre mods). El fondo principal nunca se pinta: se respeta el de la terminal.
import type { AgentState } from '../domain/agent-list'

export type Palette = {
  surface: string
  accent: string
  incoming: string
  outgoing: string
  added: string
  modified: string
  deleted: string
  text: string
  muted: string
  border: string
}

const DARK: Palette = {
  surface: '#141A26',
  accent: '#A78BFA',
  incoming: '#60A5FA',
  outgoing: '#2DD4BF',
  added: '#4ADE80',
  modified: '#FBBF24',
  deleted: '#FB7185',
  text: '#E2E8F0',
  muted: '#94A3B8',
  border: '#2A3346',
}

// Mismos tonos, más oscuros, para contraste sobre fondos claros.
const LIGHT: Palette = {
  surface: '#EEF2F7',
  accent: '#7C3AED',
  incoming: '#2563EB',
  outgoing: '#0F9488',
  added: '#16A34A',
  modified: '#B45309',
  deleted: '#E11D48',
  text: '#0F172A',
  muted: '#475569',
  border: '#CBD5E1',
}

export function paletteFor(name: unknown): Palette {
  return name === 'light' ? LIGHT : DARK
}

export function toneColor(palette: Palette, tone: 'info' | 'success' | 'warning' | 'error'): string {
  return tone === 'success' ? palette.added : tone === 'warning' ? palette.modified : tone === 'error' ? palette.deleted : palette.incoming
}

/** Color del estado nativo de un agente: working verde, blocked ámbar (pide una decisión), done azul, idle gris. */
export function statusColor(palette: Palette, status: string): string {
  switch (status) {
    case 'working': return palette.added
    case 'blocked': return palette.modified
    case 'done': return palette.incoming
    default: return palette.muted
  }
}

/** Glifo del estado nativo (forma además de color, como en la barra de Herdr). */
export function statusGlyph(status: string): string {
  switch (status) {
    case 'working': return '●'
    case 'blocked': return '■'
    case 'done': return '◆'
    case 'idle': return '○'
    default: return '·'
  }
}

// --- Estado clasificado (domain/agent-list.ts): semántica de color de la interfaz -----------
// violeta = planeación, verde = actividad, ámbar = pendiente/bloqueado, rojo = error, azul = hecho, gris = reposo.

export function stateColor(palette: Palette, state: AgentState): string {
  switch (state) {
    case 'approval':
    case 'blocked': return palette.modified
    case 'failed': return palette.deleted
    case 'planReady':
    case 'planning':
    case 'reviewing': return palette.accent
    case 'working': return palette.added
    case 'done': return palette.incoming
    default: return palette.muted
  }
}

export function stateGlyph(state: AgentState): string {
  switch (state) {
    case 'approval':
    case 'blocked': return '■'
    case 'failed': return '✕'
    case 'planReady': return '◆'
    case 'planning': return '◇'
    case 'reviewing': return '◐'
    case 'working': return '●'
    case 'done': return '✓'
    case 'ready': return '○'
    default: return '·'
  }
}

/** Etiquetas cortas para columnas estrechas (≤ 9 caracteres). */
export const STATE_SHORT: Record<AgentState, string> = {
  approval: 'Approval',
  blocked: 'Blocked',
  failed: 'Failed',
  planReady: 'Plan rdy',
  working: 'Working',
  planning: 'Planning',
  reviewing: 'Review',
  done: 'Done',
  ready: 'Ready',
  unknown: 'Unknown',
}
