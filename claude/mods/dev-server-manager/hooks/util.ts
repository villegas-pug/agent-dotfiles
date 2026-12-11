// Utilidades puras sin dependencias del motor.

/** Hash no criptográfico de 53 bits (cyrb53), en base 36: sirve de clave y de huella. */
export function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Base64 del texto en UTF-16LE, el formato de `powershell -EncodedCommand`. */
export function toBase64Utf16(text: string): string {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    bytes.push(code & 0xff, code >> 8)
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += B64[a >> 2]
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)]
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]
    out += c === undefined ? '=' : B64[c & 63]
  }
  return out
}

export function slug(text: string): string {
  const value = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return value || 'service'
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text
}

export type NameResult = { isOk: true; value: string } | { isOk: false; message: string }

/** Nombre visible de un servicio: una sola línea, 1-24 caracteres y sin espacios sobrantes. */
export function normalizeName(raw: string): NameResult {
  const value = raw.trim()
  if (!value || /[\r\n]/.test(value) || value.length > 24) {
    return { isOk: false, message: 'The name must be 1-24 characters on a single line.' }
  }
  return { isOk: true, value }
}

/** Último tramo de una ruta, para nombrar el proyecto. */
export function baseName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

export function joinPath(root: string, relative: string): string {
  if (relative === '.' || relative === '') return root
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${relative.split('/').join(sep)}`
}

/** `0:14` bajo una hora; `12m` hasta un día; `3h` o más. */
export function formatUptime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total < 3600) {
    const minutes = Math.floor(total / 60)
    const seconds = total % 60
    return total < 600 ? `${minutes}:${String(seconds).padStart(2, '0')}` : `${minutes}m`
  }
  const hours = Math.floor(total / 3600)
  return hours < 48 ? `${hours}h${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}` : `${Math.floor(hours / 24)}d`
}

/** Escapa un valor para ponerlo entre comillas simples de PowerShell. */
export function psQuote(value: string): string {
  // PowerShell trata como comilla simple también U+2018–U+201B: todas se duplican.
  return `'${value.replace(/['‘’‚‛]/g, quote => quote + quote)}'`
}

/** Quita secuencias ANSI (colores, cursor) de una línea de log. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
}
