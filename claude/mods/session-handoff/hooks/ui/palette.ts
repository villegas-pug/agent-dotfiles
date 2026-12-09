// Tokens de color semánticos, los mismos que GitFlow para mantener la coherencia visual
// (copia deliberada: los mods no se importan entre sí). El fondo principal nunca se pinta.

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
