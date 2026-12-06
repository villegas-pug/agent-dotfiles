// Inferencia de modelo, esfuerzo y permisos desde transcripciones nativas (solo lectura, puro).
// Todo lo obtenido aquí se etiqueta como `inf`, nunca como configuración registrada.

export type Inferred = {
  model: string | null
  effort: string | null
  permissionMode: string | null
  sandbox: string | null
  approval: string | null
  transcript: string | null
}

export const EMPTY_INFERRED: Inferred = { model: null, effort: null, permissionMode: null, sandbox: null, approval: null, transcript: null }

/** Identificador de sesión seguro para construir rutas (evita path traversal). */
export function isSafeId(id: string): boolean {
  return id.length > 0 && id.length < 100 && /^[A-Za-z0-9_-]+$/.test(id)
}

function lines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of text.split('\n')) {
    try {
      const value = JSON.parse(line) as unknown
      if (value && typeof value === 'object') out.push(value as Record<string, unknown>)
    } catch {
      // Línea cortada o no JSON.
    }
  }
  return out
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** Claude JSONL: último `message.model` (sin sintéticos), `effort` y `permissionMode`. */
export function parseClaude(text: string): Inferred {
  const out = { ...EMPTY_INFERRED }
  for (const value of lines(text)) {
    const model = str((value['message'] as Record<string, unknown> | undefined)?.['model'])
    if (model && !model.startsWith('<')) out.model = model
    const effort = str(value['effort'])
    if (effort) out.effort = effort
    const mode = str(value['permissionMode'])
    if (mode) out.permissionMode = mode
  }
  return out
}

/** Codex `turn_context`: modelo, esfuerzo, sandbox y política de aprobación. */
export function parseCodex(text: string): Inferred {
  const out = { ...EMPTY_INFERRED }
  for (const value of lines(text)) {
    if (value['type'] !== 'turn_context') continue
    const payload = (value['payload'] ?? {}) as Record<string, unknown>
    out.model = str(payload['model']) ?? out.model
    out.effort = str(payload['effort']) ?? out.effort
    out.sandbox = str((payload['sandbox_policy'] as Record<string, unknown> | undefined)?.['type']) ?? out.sandbox
    const approval = payload['approval_policy']
    if (typeof approval === 'string') out.approval = approval
    else if (approval && typeof approval === 'object') out.approval = Object.keys(approval)[0] ?? out.approval
  }
  return out
}
