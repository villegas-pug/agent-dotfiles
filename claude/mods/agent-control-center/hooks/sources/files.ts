// Acceso a archivos con $.fs: lecturas tolerantes, JSON y escritura condicional con reintento.
import type { EngineInterface, FsEntry } from 'claude-code'

/** Lista un directorio; vacío si no existe o no se puede leer. */
export async function listDir($: EngineInterface, path: string): Promise<FsEntry[]> {
  try {
    return [...(await $.fs.list(path))]
  } catch {
    return []
  }
}

export async function readText($: EngineInterface, path: string): Promise<string | null> {
  try {
    return await $.fs.read(path)
  } catch {
    return null
  }
}

/** Últimos `bytes` de un archivo (las transcripciones y los registros pueden ser grandes). */
export async function readTail($: EngineInterface, path: string, bytes: number): Promise<string | null> {
  try {
    const { size } = await $.fs.stat(path)
    return await $.fs.read(path, { offset: Math.max(0, size - bytes), length: Math.min(bytes, 4 * 1024 * 1024) })
  } catch {
    return null
  }
}

export async function readJson<T>($: EngineInterface, path: string): Promise<T | null> {
  const text = await readText($, path)
  if (text === null) return null
  try {
    return JSON.parse(text.replace(/^﻿/, '')) as T
  } catch {
    return null
  }
}

export async function writeJson($: EngineInterface, path: string, value: unknown): Promise<void> {
  await $.fs.write(path, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Lee, transforma y escribe con `ifVersion`: atómico frente a otras sesiones que usen el mismo
 * mecanismo. Reintenta ante una carrera; `change` recibe null si el archivo no existe.
 */
export async function updateFile(
  $: EngineInterface,
  path: string,
  change: (current: string | null) => string,
  attempts = 5,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    let version = 0
    let current: string | null = null
    try {
      const stat = await $.fs.stat(path)
      version = stat.version ?? 0
      current = await $.fs.read(path)
    } catch {
      version = 0
      current = null
    }
    try {
      const result = await $.fs.write(path, change(current), { ifVersion: version })
      if (result.isSet) return true
    } catch {
      // ELOCKED / EBUSY: se reintenta.
    }
    await $.clock.sleep(20 + attempt * 30)
  }
  return false
}
