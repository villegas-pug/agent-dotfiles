// Puerto esperado de un servicio, deducido de la configuración del propio proyecto. Funciones puras.

const PORT = '(\\d{2,5})'

function valid(raw: string | undefined): number | undefined {
  const port = Number(raw)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined
}

/** `--port 3001`, `--port=3001`, `-p 3001` o `PORT=3001` dentro del cuerpo de un script. */
export function portFromScript(body: string | undefined): number | undefined {
  if (!body) return undefined
  const match = new RegExp(`--port(?:=|\\s+)${PORT}`).exec(body) ?? new RegExp(`\\s-p\\s+${PORT}`).exec(body) ?? new RegExp(`\\bPORT=${PORT}`).exec(body)
  return valid(match?.[1])
}

/** `projects.<x>.architect.serve.options.port` de angular.json. */
export function portFromAngularJson(text: string | null): number | undefined {
  if (!text) return undefined
  try {
    const json = JSON.parse(text) as { projects?: Record<string, { architect?: { serve?: { options?: { port?: unknown } } } }> }
    for (const project of Object.values(json.projects ?? {})) {
      const port = project.architect?.serve?.options?.port
      if (typeof port === 'number' && valid(String(port))) return port
    }
  } catch {
    // JSON inválido: se usa el puerto por defecto.
  }
  return undefined
}

/** `server: { port: 3001 }` de vite.config.*. Aproximación textual: no se evalúa el archivo. */
export function portFromViteConfig(text: string | null): number | undefined {
  if (!text) return undefined
  const server = /server\s*:\s*\{[^}]*?\bport\s*:\s*(\d{2,5})/s.exec(text)
  return valid(server?.[1])
}

/** `PORT=` o `VITE_PORT=` de un archivo .env. */
export function portFromEnv(text: string | null): number | undefined {
  if (!text) return undefined
  return valid(new RegExp(`^\\s*(?:VITE_|SERVER_)?PORT\\s*=\\s*['"]?${PORT}`, 'm').exec(text)?.[1])
}

/** `server.port` de application.properties o del bloque `server:` de application.yml. */
export function portFromSpring(properties: string | null, yaml: string | null): number | undefined {
  const fromProps = properties ? valid(new RegExp(`^\\s*server\\.port\\s*[=:]\\s*${PORT}`, 'm').exec(properties)?.[1]) : undefined
  if (fromProps) return fromProps
  if (!yaml) return undefined
  const block = /^server:\s*\r?\n((?:[ \t]+.*\r?\n?)+)/m.exec(yaml)
  return valid(new RegExp(`^[ \\t]+port:\\s*${PORT}`, 'm').exec(block?.[1] ?? '')?.[1])
}
