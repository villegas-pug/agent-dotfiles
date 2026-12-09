// Fallback con Haiku: solo bajo demanda (botón «Ask Haiku») y solo cuando las reglas no dedujeron un comando.
// Nunca cambia el modelo de la sesión y nunca recurre a otro modelo si Haiku no está disponible.
import type { EngineInterface } from 'claude-code'
import type { Candidate, Unresolved } from '../../types'
import { clip, joinPath, slug } from '../util'

const SAFE_COMMAND = /^[A-Za-z0-9_@:./\\ =,+-]+$/
const RUNNERS = new Set([
  'npm', 'npx', 'pnpm', 'yarn', 'bun', 'node', 'deno', 'python', 'python3', 'py', 'uvicorn', 'flask', 'gunicorn',
  'mvn', 'mvnw', 'gradle', 'gradlew', 'java', 'dotnet', 'go', 'cargo', 'ruby', 'rails', 'php',
])

/** La propuesta de un modelo se acepta solo si es un comando simple de un ejecutor conocido. */
export function isSafeCommand(command: string): boolean {
  if (!SAFE_COMMAND.test(command)) return false
  const first = command.trim().split(/\s+/)[0] ?? ''
  const runner = (first.split(/[\\/]/).pop() ?? '').replace(/\.(cmd|bat|exe)$/i, '')
  return RUNNERS.has(runner)
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['services'],
  properties: {
    services: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['dir', 'name', 'role', 'tech', 'command', 'port'],
        properties: {
          dir: { type: 'string' },
          name: { type: 'string' },
          role: { type: 'string', enum: ['frontend', 'backend'] },
          tech: { type: 'string' },
          command: { type: 'string' },
          port: { type: 'integer' },
        },
      },
    },
  },
} as const

export type AiOutcome = { isOk: true; candidates: Candidate[] } | { isOk: false; reason: string }

type Proposal = { dir: string; name: string; role: 'frontend' | 'backend'; tech: string; command: string; port: number }

/** Recorta un manifiesto a lo imprescindible y enmascara credenciales antes de enviarlo. */
async function excerpt($: EngineInterface, root: string, dir: string, manifest: string): Promise<string> {
  try {
    const text = await $.fs.read(joinPath(joinPath(root, dir), manifest))
    return await $.session.redact(clip(text, 2500))
  } catch {
    return ''
  }
}

export async function proposeWithHaiku($: EngineInterface, root: string, unresolved: Unresolved[]): Promise<AiOutcome> {
  const parts: string[] = []
  for (const item of unresolved.slice(0, 6)) {
    for (const manifest of item.manifests.slice(0, 2)) {
      parts.push(`### ${item.dir}/${manifest}\n${await excerpt($, root, item.dir, manifest)}`)
    }
  }
  const prompt = [
    'For each folder below, decide whether it is a development server and, if so, give the single command that starts it in development mode.',
    'Rules: use only a script or task that the manifest itself defines; one simple command, no shell operators; never install dependencies; skip libraries and tooling folders; port is 0 when unknown.',
    `Valid folders: ${unresolved.map(item => item.dir).join(', ')}`,
    '',
    parts.join('\n\n'),
  ].join('\n')

  const result = await $.model.complete({ model: 'haiku', prompt, schema: SCHEMA, maxTokens: 700, effort: 'low', timeoutMs: 25_000 })
  if (!result.isAnswered) {
    const why = result.reason === 'api-error' ? `API error${'status' in result ? ` ${String(result.status)}` : ''}` : result.reason
    return { isOk: false, reason: `Haiku is not available (${why}). No other model was used.` }
  }

  let proposals: Proposal[] = []
  try {
    proposals = (JSON.parse(result.text) as { services: Proposal[] }).services
  } catch {
    return { isOk: false, reason: 'Haiku returned an unreadable answer. Nothing was changed.' }
  }
  const valid = new Set(unresolved.map(item => item.dir))
  const candidates: Candidate[] = []
  for (const proposal of proposals) {
    if (!valid.has(proposal.dir) || !isSafeCommand(proposal.command)) continue
    candidates.push({
      id: slug(`${proposal.dir}-${proposal.tech}`),
      name: clip(proposal.name || proposal.dir, 24),
      role: proposal.role === 'frontend' ? 'frontend' : 'backend',
      tech: clip(proposal.tech || 'Custom', 24),
      cwd: proposal.dir,
      command: proposal.command.trim(),
      port: proposal.port > 0 && proposal.port <= 65535 ? proposal.port : undefined,
      startTimeoutSec: 90,
      source: `${proposal.dir === '.' ? '' : `${proposal.dir}/`}${unresolved.find(item => item.dir === proposal.dir)?.manifests[0] ?? ''}`,
      alternatives: [],
      isIncluded: true,
    })
  }
  return candidates.length > 0
    ? { isOk: true, candidates }
    : { isOk: false, reason: 'Haiku found no safe command to propose. Add the service by hand if needed.' }
}
