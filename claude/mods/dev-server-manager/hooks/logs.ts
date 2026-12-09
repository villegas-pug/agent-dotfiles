// Lectura acotada de logs: solo la cola del archivo, nunca el archivo completo.
import type { EngineInterface } from 'claude-code'
import type { LogLevel, LogLine } from '../types'
import { clip, stripAnsi } from './util'

const TAIL_BYTES = 64 * 1024
const MAX_LINES = 400

const ERROR = /\b(error|exception|fatal|panic|failed|traceback|eaddrinuse|econnrefused|cannot find module|unhandled)\b/i
const WARN = /\b(warn|warning|deprecated)\b/i

export function classify(text: string): LogLevel {
  if (ERROR.test(text)) return 'error'
  if (WARN.test(text)) return 'warn'
  return 'info'
}

/** Convierte el texto leído en líneas limpias; descarta la primera si la lectura empezó a mitad de archivo. */
export function parseTail(raw: string, isPartial: boolean): LogLine[] {
  const rows = raw.split(/\r?\n/)
  if (isPartial) rows.shift()
  return rows
    // Una barra de progreso reescribe la línea con «\r»: solo vale lo último.
    .map(row => stripAnsi(row.split('\r').pop() ?? '').trimEnd())
    .filter(row => row.length > 0)
    .slice(-MAX_LINES)
    .map(row => ({ text: clip(row, 400), level: classify(row) }))
}

export type Tail = { lines: LogLine[]; size: number }

/** null si el log todavía no existe. */
export async function readTail($: EngineInterface, path: string): Promise<Tail | null> {
  try {
    const { size } = await $.fs.stat(path)
    const offset = Math.max(0, size - TAIL_BYTES)
    const raw = size === 0 ? '' : await $.fs.read(path, { offset, length: size - offset })
    return { lines: parseTail(raw, offset > 0), size }
  } catch {
    return null
  }
}

/** Última línea de error del log: explica por qué un servicio cayó. */
export function lastIssue(lines: readonly LogLine[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (line?.level === 'error') return clip(line.text.trim(), 140)
  }
  return undefined
}
