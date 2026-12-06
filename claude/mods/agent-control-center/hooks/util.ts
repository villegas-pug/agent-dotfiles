// Utilidades puras compartidas (clip, hashText y formatAge proceden de claude/mods/gitflow/hooks/util.ts).

/** Hash FNV-1a de 32 bits en hexadecimal: estable y barato para comparar estados. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** SHA-256 en hexadecimal (crypto.subtle del entorno del mod). */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** JSON canónico: claves ordenadas en todos los niveles (base estable para hashes). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** Edad legible y corta: «12s», «3m», «2h», «4d». */
export function formatAge(fromMs: number | null, nowMs: number): string {
  if (fromMs === null) return 'never'
  const seconds = Math.max(0, Math.round((nowMs - fromMs) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

/** Recorta a `max` caracteres con elipsis. */
export function clip(text: string, max: number): string {
  if (max <= 1) return text.slice(0, Math.max(0, max))
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Rellena a la derecha hasta `width` (recortando si excede). */
export function padEnd(text: string, width: number): string {
  const cut = clip(text, width)
  return cut + ' '.repeat(Math.max(0, width - cut.length))
}

/** Identificador corto aleatorio en hexadecimal. */
export function uniqueId(length = 8): string {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('').slice(0, length)
}

/** Une segmentos de ruta con `/` (el motor acepta separadores mixtos en Windows). */
export function joinPath(...parts: string[]): string {
  return parts
    .filter(Boolean)
    .map((part, i) => (i === 0 ? part.replace(/[\\/]+$/, '') : part.replace(/^[\\/]+|[\\/]+$/g, '')))
    .join('/')
}

/** Último segmento de una ruta con / o \. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Normaliza el mensaje de un error desconocido. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
