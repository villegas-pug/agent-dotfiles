// Utilidades puras compartidas.

/** Hash FNV-1a de 32 bits en hexadecimal: estable y barato para comparar estados. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** Edad legible y corta: «12s ago», «3m ago», «2h ago». */
export function formatAge(fromMs: number | null, nowMs: number): string {
  if (fromMs === null) return 'never'
  const seconds = Math.max(0, Math.round((nowMs - fromMs) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  return `${Math.round(minutes / 60)}h ago`
}

/** Dos dígitos como en el mockup («02»), sin recortar números mayores. */
export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Último segmento de una ruta con / o \. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Acorta una ruta absoluta reemplazando el home por ~ si se reconoce. */
export function shortenPath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const match = /^(?:[A-Za-z]:)?\/(?:Users|home)\/[^/]+(\/.*)?$/.exec(normalized)
  return match ? `~${match[1] ?? ''}` : normalized
}

/** Recorta a `max` caracteres con elipsis. */
export function clip(text: string, max: number): string {
  if (max <= 1) return text.slice(0, Math.max(0, max))
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
