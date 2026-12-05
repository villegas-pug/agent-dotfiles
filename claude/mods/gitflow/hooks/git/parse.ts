// Parser puro de `git status --porcelain=v2 --branch -z`.
import type { FileChange, FileKind } from '../../types'

export type ParsedStatus = {
  branch: string | null
  isDetached: boolean
  upstream: string | null
  ahead: number
  behind: number
  files: FileChange[]
}

/** Separa `count` campos por espacio y deja el resto (la ruta, que puede tener espacios). */
function splitFields(line: string, count: number): { fields: string[]; rest: string } {
  const fields: string[] = []
  let index = 0
  for (let i = 0; i < count; i++) {
    const next = line.indexOf(' ', index)
    if (next === -1) return { fields, rest: '' }
    fields.push(line.slice(index, next))
    index = next + 1
  }
  return { fields, rest: line.slice(index) }
}

/** Traduce el par XY de porcelain al tipo de cambio que muestra la UI. */
export function kindFromXY(xy: string): FileKind {
  const x = xy[0] ?? '.'
  const y = xy[1] ?? '.'
  if (x === 'D' || y === 'D') return 'deleted'
  if (x === 'A') return 'added'
  if (x === 'R' || x === 'C') return 'renamed'
  return 'modified'
}

export function parseStatusV2(output: string): ParsedStatus {
  const status: ParsedStatus = {
    branch: null,
    isDetached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [],
  }
  const records = output.split('\0')

  for (let i = 0; i < records.length; i++) {
    const record = records[i] ?? ''
    if (record === '') continue

    if (record.startsWith('# ')) {
      const [key, ...values] = record.slice(2).split(' ')
      const value = values.join(' ')
      if (key === 'branch.head') {
        status.isDetached = value === '(detached)'
        status.branch = status.isDetached ? null : value
      } else if (key === 'branch.upstream') {
        status.upstream = value
      } else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value)
        status.ahead = Number(match?.[1] ?? 0)
        status.behind = Number(match?.[2] ?? 0)
      }
      continue
    }

    const type = record[0]
    if (type === '1') {
      const { fields, rest } = splitFields(record, 8)
      status.files.push({ path: rest, kind: kindFromXY(fields[1] ?? '..'), isUntracked: false })
    } else if (type === '2') {
      const { rest } = splitFields(record, 9)
      // Con -z la ruta original va en el registro siguiente.
      const origPath = records[i + 1] ?? ''
      i++
      status.files.push({ path: rest, origPath, kind: 'renamed', isUntracked: false })
    } else if (type === 'u') {
      const { rest } = splitFields(record, 10)
      status.files.push({ path: rest, kind: 'conflict', isUntracked: false })
    } else if (type === '?') {
      status.files.push({ path: record.slice(2), kind: 'added', isUntracked: true })
    }
  }

  status.files.sort((a, b) => a.path.localeCompare(b.path))
  return status
}

/** Conteos para la UI: añadidos, modificados (incluye renombrados), eliminados, conflictos. */
export function countKinds(files: readonly FileChange[]): {
  added: number
  modified: number
  deleted: number
  conflicts: number
} {
  const counts = { added: 0, modified: 0, deleted: 0, conflicts: 0 }
  for (const file of files) {
    if (file.kind === 'added') counts.added++
    else if (file.kind === 'deleted') counts.deleted++
    else if (file.kind === 'conflict') counts.conflicts++
    else counts.modified++
  }
  return counts
}

/** Nombre del remoto a partir del upstream «origin/main». */
export function remoteOf(upstream: string | null): string | null {
  if (!upstream) return null
  const slash = upstream.indexOf('/')
  return slash > 0 ? upstream.slice(0, slash) : null
}

/** Rama remota a partir del upstream «origin/feature/x» → «feature/x». */
export function upstreamBranchOf(upstream: string | null): string | null {
  if (!upstream) return null
  const slash = upstream.indexOf('/')
  return slash > 0 ? upstream.slice(slash + 1) : null
}
