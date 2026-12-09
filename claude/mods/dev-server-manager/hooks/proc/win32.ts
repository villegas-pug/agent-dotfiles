// Windows: lanzamiento por WMI (Win32_Process.Create), sondeo con CIM y NetTCPConnection, parada con taskkill.
//
// Por qué WMI: el proceso lo crea el servicio WMI, no PowerShell. No hereda las tuberías de stdout de
// `$.process.run` (con Start-Process la llamada no vería EOF mientras el servidor viva) ni queda dentro
// del job object de Claude Code, así que sobrevive a recargas del mod y al cierre de la sesión.
// Contrapartida: el entorno es el del usuario en el registro (PATH de usuario y de sistema), no el de
// la terminal desde la que se abrió Claude Code.
import type { EngineInterface } from 'claude-code'
import { psQuote, toBase64Utf16 } from '../util'
import { extractJson, type KillResult, type LaunchRequest, type LaunchResult, type PortOwner, type ProbeItem, type ProbeResult, type ProbeTarget } from './types'

const POWERSHELL = ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']

async function runPowerShell($: EngineInterface, script: string, timeoutMs: number) {
  return $.process.run([...POWERSHELL, toBase64Utf16(script)], { timeoutMs })
}

/** Línea de comandos del proceso raíz. El marcador (ruta del log) aparece en ella tal cual. */
export function buildCommandLine(command: string, logPath: string): string {
  // Los paréntesis hacen que la redirección cubra toda la línea (`a && b`, `a | b`), no solo el último comando.
  return `cmd.exe /d /s /c "(${command}) > "${logPath}" 2>&1"`
}

export function launchScript(request: LaunchRequest): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$line = ${psQuote(buildCommandLine(request.command, request.logPath))}`,
    `$dir = ${psQuote(request.cwd)}`,
    "$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }",
    "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; CurrentDirectory = $dir; ProcessStartupInformation = $startup }",
    'if ($r.ReturnValue -ne 0) { throw "Win32_Process.Create returned $($r.ReturnValue)" }',
    '$p = Get-CimInstance Win32_Process -Filter "ProcessId=$($r.ProcessId)"',
    "[pscustomobject]@{ pid = [int]$r.ProcessId; create = $p.CreationDate.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress",
  ].join('\n')
}

export function probeScript(targets: ProbeTarget[], ports: number[]): string {
  const input = JSON.stringify({ targets, ports })
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$in = ConvertFrom-Json ${psQuote(input)}`,
    '$targets = @($in.targets)',
    '$wantPorts = @($in.ports | ForEach-Object { [int]$_ })',
    '$procs = @{}',
    '$kids = @{}',
    'foreach ($p in (Get-CimInstance Win32_Process)) { $procs[[int]$p.ProcessId] = $p }',
    // Sin lista de procesos no se puede afirmar que algo murió: falla en lugar de inventar «ningún proceso vivo».
    "if ($procs.Count -eq 0) { throw 'process list unavailable' }",
    // Un hijo solo cuenta si nació después que su padre: un PID reutilizado no entra en el árbol.
    'foreach ($p in $procs.Values) {',
    '  $parent = [int]$p.ParentProcessId',
    '  if (-not $procs.ContainsKey($parent) -or $p.CreationDate -lt $procs[$parent].CreationDate) { continue }',
    "  if (-not $kids.ContainsKey($parent)) { $kids[$parent] = New-Object 'System.Collections.Generic.List[int]' }",
    '  $kids[$parent].Add([int]$p.ProcessId)',
    '}',
    '$listen = @(Get-NetTCPConnection -State Listen | Select-Object LocalPort, OwningProcess)',
    '$items = @()',
    'foreach ($t in $targets) {',
    '  $proc = $procs[[int]$t.pid]',
    '  $alive = [bool]$proc',
    '  $same = $false',
    "  if ($proc) { $same = ($proc.CreationDate.ToUniversalTime().ToString('o') -eq [string]$t.create) -and ([string]$proc.CommandLine).Contains([string]$t.marker) }",
    "  $tree = New-Object 'System.Collections.Generic.HashSet[int]'",
    '  if ($same) {',
    "    $queue = New-Object 'System.Collections.Generic.Queue[int]'",
    '    $queue.Enqueue([int]$t.pid)',
    '    while ($queue.Count -gt 0) {',
    '      $cur = $queue.Dequeue()',
    '      if ($tree.Add($cur) -and $kids.ContainsKey($cur)) { foreach ($k in $kids[$cur]) { $queue.Enqueue($k) } }',
    '    }',
    '  }',
    '  $ports = @($listen | Where-Object { $tree.Contains([int]$_.OwningProcess) } | ForEach-Object { [int]$_.LocalPort } | Sort-Object -Unique)',
    '  $items += [pscustomobject]@{ id = [string]$t.id; isAlive = $alive; isSame = $same; ports = $ports }',
    '}',
    '$owners = @()',
    'foreach ($c in ($listen | Where-Object { $wantPorts -contains [int]$_.LocalPort })) {',
    '  $owner = $procs[[int]$c.OwningProcess]',
    '  $owners += [pscustomobject]@{ port = [int]$c.LocalPort; pid = [int]$c.OwningProcess; name = [string]$owner.Name }',
    '}',
    '[pscustomobject]@{ items = $items; owners = $owners } | ConvertTo-Json -Compress -Depth 5',
  ].join('\n')
}

type RawProbe = { items?: ProbeItem[] | ProbeItem; owners?: PortOwner[] | PortOwner }

const asList = <T>(value: T[] | T | undefined): T[] => (Array.isArray(value) ? value : value ? [value] : [])

export async function probe($: EngineInterface, targets: ProbeTarget[], ports: number[]): Promise<ProbeResult> {
  if (targets.length === 0 && ports.length === 0) return { items: [], owners: [] }
  const result = await runPowerShell($, probeScript(targets, ports), 20_000)
  const raw = extractJson<RawProbe>(result.stdout)
  if (!raw) throw new Error(`probe failed: ${(result.stderr || result.stdout).slice(0, 200)}`)
  return {
    items: asList(raw.items).map(item => ({ ...item, ports: asList(item.ports as number[] | number | undefined) })),
    owners: asList(raw.owners),
  }
}

export async function launch($: EngineInterface, request: LaunchRequest): Promise<LaunchResult> {
  try {
    const result = await runPowerShell($, launchScript(request), 20_000)
    const parsed = extractJson<{ pid: number; create: string }>(result.stdout)
    if (result.exitCode !== 0 || !parsed) {
      return { isOk: false, message: `WMI could not start the process: ${(result.stderr || result.stdout).trim().split('\n')[0]?.slice(0, 160) ?? 'unknown error'}` }
    }
    return { isOk: true, pid: parsed.pid, create: parsed.create, marker: request.logPath }
  } catch (error) {
    return { isOk: false, message: `Launch failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export async function kill($: EngineInterface, target: ProbeTarget): Promise<KillResult> {
  const { items } = await probe($, [target], [])
  const state = items[0]
  if (!state?.isAlive) return { isOk: true }
  if (!state.isSame) return { isOk: false, reason: 'foreign', message: `PID ${target.pid} is no longer the process this mod started; it was left untouched.` }
  const result = await $.process.run(['taskkill', '/PID', String(target.pid), '/T', '/F'], { timeoutMs: 15_000 })
  if (result.exitCode !== 0) return { isOk: false, reason: 'failed', message: `taskkill failed: ${(result.stderr || result.stdout).trim().slice(0, 160)}` }
  return { isOk: true }
}

export async function openUrl($: EngineInterface, url: string): Promise<void> {
  await $.process.run(['rundll32', 'url.dll,FileProtocolHandler', url], { timeoutMs: 10_000 })
}
