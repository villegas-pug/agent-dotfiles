// Rutas como texto (puro): normalización léxica, contención y comparación. Windows no distingue
// mayúsculas y admite `\` y `/`; se detecta por la letra de unidad o el prefijo UNC.

export function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:/.test(path) || path.startsWith('\\\\')
}

export function isAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\\\')
}

/** Segmentos normalizados (`.` y `..` resueltos sin tocar el disco); la raíz es el primer segmento. */
function segments(path: string): string[] {
  const isWin = isWindowsPath(path)
  const parts = path.split(isWin ? /[\\/]+/ : /\/+/)
  const out: string[] = []
  parts.forEach((part, index) => {
    if (index === 0) {
      out.push(isWin ? part.toUpperCase() : part)
      return
    }
    if (part === '' || part === '.') return
    if (part === '..') {
      if (out.length > 1) out.pop()
      return
    }
    out.push(part)
  })
  return out
}

/** Une y normaliza léxicamente. */
export function normalize(path: string): string {
  const isWin = isWindowsPath(path)
  const parts = segments(path)
  const joined = parts.join(isWin ? '\\' : '/')
  if (!isWin && path.startsWith('/')) return joined.startsWith('/') ? joined || '/' : `/${joined}`
  return parts.length === 1 && isWin ? `${joined}\\` : joined
}

export function join(base: string, relative: string): string {
  return normalize(`${base}${isWindowsPath(base) ? '\\' : '/'}${relative}`)
}

function key(path: string): string[] {
  const isWin = isWindowsPath(path)
  return segments(path).map(part => (isWin ? part.toLowerCase() : part))
}

/** `path` está dentro de `base` (o es igual), comparando segmentos. */
export function isWithin(path: string, base: string): boolean {
  const p = key(path)
  const b = key(base)
  return p.length >= b.length && b.every((part, i) => part === p[i])
}

export function samePath(left: string, right: string): boolean {
  if (!left || !right) return false
  const l = key(left)
  const r = key(right)
  return l.length === r.length && l.every((part, i) => part === r[i])
}

/** Ruta relativa de `path` respecto a `base` con `/` ('' si son iguales; null si no está dentro). */
export function relativeTo(path: string, base: string): string | null {
  if (!isWithin(path, base)) return null
  const p = normalize(path).split(/[\\/]+/)
  const b = normalize(base).split(/[\\/]+/).filter(Boolean)
  return p.filter(Boolean).slice(b.length).join('/')
}
