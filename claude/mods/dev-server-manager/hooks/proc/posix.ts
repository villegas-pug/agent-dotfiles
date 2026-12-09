// Linux y macOS: cada servidor se lanza con `set -m` (grupo de procesos propio) y `nohup`, con stdin en
// /dev/null y stdout/stderr en el log, de modo que no hereda ninguna tubería de Claude Code. El proceso
// raíz es líder de su grupo (pgid == pid): la parada manda la señal al grupo completo.
import type { EngineInterface } from 'claude-code'
import { hash } from '../util'
import type { KillResult, LaunchRequest, LaunchResult, PortOwner, ProbeItem, ProbeResult, ProbeTarget } from './types'

const LAUNCH = `
dir="$1"; log="$2"; cmd="$3"; marker="$4"
cd "$dir" || { echo "cd failed: $dir" >&2; exit 2; }
mkdir -p "$(dirname "$log")"
# El marcador viaja como $0 y eval + exit impiden que el shell haga exec del último comando y lo pierda.
if command -v setsid >/dev/null 2>&1; then
  setsid nohup sh -c 'eval "$1"; exit $?' "$marker" "$cmd" >"$log" 2>&1 </dev/null &
else
  set -m
  nohup sh -c 'eval "$1"; exit $?' "$marker" "$cmd" >"$log" 2>&1 </dev/null &
fi
pid=$!
sleep 0.3
pgid=$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' ')
if [ "$pgid" != "$pid" ]; then
  kill "$pid" 2>/dev/null
  echo "no process group for pid $pid" >&2
  exit 3
fi
start=$(LC_ALL=C ps -o lstart= -p "$pid" 2>/dev/null | sed 's/^ *//;s/ *$//')
echo "$pid|$start"
`

const PROBE = `
export LC_ALL=C
descendants() {
  ps -A -o pid= -o ppid= | awk -v root="$1" '{ kids[$2] = kids[$2] " " $1 } END { n = 1; q[1] = root; seen[root] = 1; for (i = 1; i <= n; i++) { out = out q[i] " "; m = split(kids[q[i]], a, " "); for (j = 1; j <= m; j++) { if (!(a[j] in seen)) { seen[a[j]] = 1; q[++n] = a[j] } } } print out }'
}
listen() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP -sTCP:LISTEN -F pn 2>/dev/null | awk '/^p/ { pid = substr($0, 2) } /^n/ { n = $0; sub(/.*:/, "", n); print pid, n }'
  elif command -v ss >/dev/null 2>&1; then
    ss -ltnpH 2>/dev/null | awk '{ addr = $4; sub(/.*:/, "", addr); if (match($0, /pid=[0-9]+/)) print substr($0, RSTART + 4, RLENGTH - 4), addr }'
  fi
}
LISTEN=$(listen)
printf '%s\\n' "$1" | while IFS='|' read -r id pid create marker; do
  [ -z "$id" ] && continue
  alive=0; same=0; ports=""
  if kill -0 "$pid" 2>/dev/null; then
    alive=1
    start=$(ps -o lstart= -p "$pid" 2>/dev/null | sed 's/^ *//;s/ *$//')
    args=$(ps -o args= -p "$pid" 2>/dev/null)
    case "$args" in *"$marker"*) [ "$start" = "$create" ] && same=1 ;; esac
  fi
  if [ "$same" = 1 ]; then
    tree=" $(descendants "$pid")"
    ports=$(printf '%s\\n' "$LISTEN" | awk -v tree="$tree" 'BEGIN { n = split(tree, a, " "); for (i = 1; i <= n; i++) s[a[i]] = 1 } ($1 in s) { print $2 }' | sort -un | tr '\\n' ',')
  fi
  printf 'T|%s|%s|%s|%s\\n' "$id" "$alive" "$same" "$ports"
done
for port in $2; do
  printf '%s\\n' "$LISTEN" | awk -v p="$port" '$2 == p { print $1; exit }' | while read -r opid; do
    printf 'O|%s|%s|%s\\n' "$port" "$opid" "$(ps -o comm= -p "$opid" 2>/dev/null | sed 's/.*\\///')"
  done
done
`

const KILL = `
pgid="$1"
kill -s TERM -- "-$pgid" 2>/dev/null
i=0
while [ "$i" -lt 50 ] && kill -0 -- "-$pgid" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
if kill -0 -- "-$pgid" 2>/dev/null; then kill -s KILL -- "-$pgid" 2>/dev/null; sleep 0.2; fi
if kill -0 -- "-$pgid" 2>/dev/null; then echo alive; else echo dead; fi
`

/** Una línea por objetivo: `id|pid|create|marker`. Los campos no pueden contener «|» ni saltos de línea. */
export function encodeTargets(targets: ProbeTarget[]): string {
  return targets.map(t => [t.id, t.pid, t.create, t.marker].join('|')).join('\n')
}

export function parseProbe(output: string): ProbeResult {
  const items: ProbeItem[] = []
  const owners: PortOwner[] = []
  for (const line of output.split('\n')) {
    const parts = line.trim().split('|')
    if (parts[0] === 'T' && parts.length >= 5) {
      items.push({
        id: parts[1] ?? '',
        isAlive: parts[2] === '1',
        isSame: parts[3] === '1',
        ports: (parts[4] ?? '').split(',').map(Number).filter(port => Number.isInteger(port) && port > 0),
      })
    } else if (parts[0] === 'O' && parts.length >= 4) {
      owners.push({ port: Number(parts[1]), pid: Number(parts[2]), name: parts[3] || 'unknown' })
    }
  }
  return { items, owners }
}

export async function probe($: EngineInterface, targets: ProbeTarget[], ports: number[]): Promise<ProbeResult> {
  if (targets.length === 0 && ports.length === 0) return { items: [], owners: [] }
  const result = await $.process.run(['sh', '-c', PROBE, 'sh', encodeTargets(targets), ports.join(' ')], { timeoutMs: 15_000 })
  return parseProbe(result.stdout)
}

export async function launch($: EngineInterface, request: LaunchRequest): Promise<LaunchResult> {
  const marker = `devsrv:${hash(request.key)}`
  try {
    const result = await $.process.run(['sh', '-c', LAUNCH, 'sh', request.cwd, request.logPath, request.command, marker], { timeoutMs: 15_000 })
    const [pid, ...rest] = result.stdout.trim().split('\n').pop()?.split('|') ?? []
    const create = rest.join('|')
    if (result.exitCode !== 0 || !pid || !/^\d+$/.test(pid) || !create) {
      return { isOk: false, message: `Could not start the process: ${(result.stderr || result.stdout).trim().split('\n')[0]?.slice(0, 160) ?? 'it exited immediately'}` }
    }
    return { isOk: true, pid: Number(pid), create, marker }
  } catch (error) {
    return { isOk: false, message: `Launch failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export async function kill($: EngineInterface, target: ProbeTarget): Promise<KillResult> {
  const { items } = await probe($, [target], [])
  const state = items[0]
  if (!state?.isAlive) return { isOk: true }
  if (!state.isSame) return { isOk: false, reason: 'foreign', message: `PID ${target.pid} is no longer the process this mod started; it was left untouched.` }
  const result = await $.process.run(['sh', '-c', KILL, 'sh', String(target.pid)], { timeoutMs: 15_000 })
  return result.stdout.includes('dead') ? { isOk: true } : { isOk: false, reason: 'failed', message: `The process group ${target.pid} did not exit after SIGKILL.` }
}

export async function openUrl($: EngineInterface, sysname: string, url: string): Promise<void> {
  await $.process.run([sysname === 'Darwin' ? 'open' : 'xdg-open', url], { timeoutMs: 10_000 })
}
