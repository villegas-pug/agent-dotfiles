// Huella de los manifiestos que justificaron un servicio: si cambia, el comando registrado puede ser inválido.
import { hash } from '../util'

type PackageJson = { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

/**
 * package.json: solo scripts y nombres de dependencias (subir una versión no invalida nada).
 * Resto de manifiestos: el contenido completo.
 */
export function fingerprintOf(path: string, text: string): string {
  if (path.endsWith('package.json')) {
    try {
      const pkg = JSON.parse(text) as PackageJson
      const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})].sort()
      return hash(JSON.stringify({ scripts: pkg.scripts ?? {}, names }))
    } catch {
      // package.json ilegible: se trata como texto.
    }
  }
  return hash(text)
}

/** Compara las huellas guardadas con las actuales. Devuelve el motivo del primer cambio, o null. */
export function staleReason(stored: Record<string, string>, current: Record<string, string | null>): string | null {
  for (const [path, fingerprint] of Object.entries(stored)) {
    const now = current[path]
    if (now === null || now === undefined) return `${path} was removed`
    if (now !== fingerprint) return `${path} changed`
  }
  return null
}
