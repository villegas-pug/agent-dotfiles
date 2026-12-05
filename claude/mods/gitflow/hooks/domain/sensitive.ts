// Detección pura de archivos sensibles: se excluyen por defecto del commit y del prompt de IA.
import { baseName } from '../util'

const SAFE_TEMPLATES = /\.(example|sample|template|dist)$/i

const SENSITIVE_NAMES: readonly RegExp[] = [
  /^\.env(\..+)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /^credentials?(\..+)?$/i,
  /^secrets?\.(json|ya?ml|toml|env|txt)$/i,
  /^service[-_]?account.*\.json$/i,
  /^\.(npmrc|pypirc|netrc|pgpass)$/i,
  /^settings\.local\.json$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|asc|gpg|tfvars|kdbx)$/i,
]

export function isSensitive(path: string): boolean {
  const name = baseName(path)
  if (SAFE_TEMPLATES.test(name)) return false
  return SENSITIVE_NAMES.some(pattern => pattern.test(name))
}

const NOISY = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|composer\.lock|poetry\.lock|go\.sum)$|\.(min\.js|min\.css|map|svg|png|jpe?g|gif|webp|ico|pdf|zip|woff2?)$/i

/** Archivos cuyo contenido no aporta al mensaje de commit (lockfiles, binarios, minificados). */
export function isNoisy(path: string): boolean {
  return NOISY.test(path.replace(/\\/g, '/'))
}

/**
 * Selección efectiva: por defecto entra todo menos lo sensible; un clic invierte ese valor.
 * (normal, sin clic) → dentro · (sensible, sin clic) → fuera · con clic → lo contrario.
 */
export function isSelected(path: string, toggled: readonly string[]): boolean {
  return isSensitive(path) === toggled.includes(path)
}
