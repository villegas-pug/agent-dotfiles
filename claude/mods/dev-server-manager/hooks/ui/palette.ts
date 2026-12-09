// Tokens de color semánticos, los mismos que usa GitFlow. El fondo principal nunca se pinta.
import type { Status, Tone } from '../../types'

export type Palette = {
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

export function toneColor(p: Palette, tone: Tone): string {
  return tone === 'success' ? p.added : tone === 'warning' ? p.modified : tone === 'error' ? p.deleted : p.incoming
}

export const STATUS_GLYPH: Record<Status, string> = { running: '●', starting: '◌', stopping: '◌', stopped: '○', error: '✖' }
export const STATUS_LABEL: Record<Status, string> = { running: 'RUNNING', starting: 'STARTING', stopping: 'STOPPING', stopped: 'STOPPED', error: 'ERROR' }

export function statusColor(p: Palette, status: Status): string {
  return status === 'running' ? p.added : status === 'starting' ? p.incoming : status === 'stopping' ? p.modified : status === 'error' ? p.deleted : p.muted
}
