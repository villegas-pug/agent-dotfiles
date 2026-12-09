// Utilidades puras compartidas.

/** Hash FNV-1a de 32 bits en hexadecimal: estable y barato para claves y cachés. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** Edad legible y corta: «12s ago», «3m ago», «2h ago», «4d ago». */
export function formatAge(fromMs: number | null, nowMs: number): string {
  if (fromMs === null) return 'never'
  const seconds = Math.max(0, Math.round((nowMs - fromMs) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`
}

/** Último segmento de una ruta con / o \. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Recorta a `max` caracteres con elipsis. */
export function clip(text: string, max: number): string {
  if (max <= 1) return text.slice(0, Math.max(0, max))
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Identificador seguro para nombres de archivo: minúsculas, dígitos y guiones. */
export function slug(text: string, fallback = 'handoff'): string {
  const value = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return value || fallback
}

/** Primera línea no vacía, recortada. */
export function firstLine(text: string, max = 120): string {
  const line = text.split('\n').map(part => part.trim()).find(Boolean) ?? ''
  return clip(line, max)
}
