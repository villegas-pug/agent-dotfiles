// Validación de integración con procesos REALES, en un directorio temporal aislado (nunca toca tus
// proyectos). Ejercita el código del mod tal cual (detección, lanzamiento desacoplado, estado, conflictos,
// identidad y parada del árbol) con un adaptador mínimo de $ servido por procesos del sistema.
//
// Uso:  bun claude/mods/dev-server-manager/sandbox/real-servers.ts
// Requiere node y bun en el PATH. Levanta servidores HTTP de prueba en puertos altos (49200+) y los detiene.
// NO prueba lo que exige el motor de Claude Code (sobrevivir a una recarga del mod o al cierre de la sesión):
// eso se comprueba a mano con la checklist del README.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineInterface, ProcessRunInit } from 'claude-code'
import { scanProject, type FsPort } from '../hooks/detect/scan'
import { createPlatform, killProcess, launchProcess, probeProcesses } from '../hooks/proc/platform'
import { deriveStatus } from '../hooks/proc/status'
import type { ProbeTarget } from '../hooks/proc/types'
import type { ServiceConfig, ServiceRecord } from '../types'

const sysname = process.platform === 'win32' ? 'Windows_NT' : process.platform === 'darwin' ? 'Darwin' : 'Linux'
const platform = createPlatform(sysname)
const base = mkdtempSync(join(tmpdir(), 'dsm-sandbox-'))
const PORT = 49200 + Math.floor(Math.random() * 200)

// Adaptador mínimo de $: lo único que usa la capa de procesos.
const $ = {
  process: {
    run: async (argv: readonly string[], init?: ProcessRunInit) => {
      const result = Bun.spawnSync({ cmd: [...argv], cwd: init?.cwd, stdin: 'ignore', timeout: init?.timeoutMs ?? 30_000 })
      if (result.exitedDueToTimeout) throw new Error(`timeout: ${argv[0]} no terminó (¿heredó la tubería?)`)
      return { exitCode: result.exitCode ?? 1, stdout: result.stdout.toString(), stderr: result.stderr.toString(), isStdoutTruncated: false, isStderrTruncated: false }
    },
  },
} as unknown as EngineInterface

let failures = 0
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? '✔' : '✖'} ${name}${detail ? `  (${detail})` : ''}`)
}

const SERVER = `require('http').createServer((req, res) => res.end('ok')).listen(${PORT}, () => console.log('listening on ${PORT}'))\n`
const project = join(base, 'shop')
mkdirSync(join(project, 'frontend'), { recursive: true })
writeFileSync(join(project, 'frontend', 'server.js'), SERVER)
writeFileSync(join(project, 'frontend', 'package.json'), JSON.stringify({ scripts: { dev: 'node server.js' }, dependencies: { express: '4' } }))

const fs: FsPort = {
  list: async dir => readdirSync(dir, { withFileTypes: true }).map(entry => ({ name: entry.name, kind: entry.isDirectory() ? 'dir' : 'file' })),
  read: async path => readFileSync(path, 'utf8'),
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let value = await read()
  while (!done(value) && Date.now() < end) {
    await sleep(500)
    value = await read()
  }
  return value
}

const launched: ProbeTarget[] = []
try {
  // 1. Detección sobre un proyecto real en disco.
  const scan = await scanProject(fs, project, platform.isWindows)
  const candidate = scan.candidates[0]
  check('detecta el servicio Node con el script del proyecto', candidate?.command === 'npm run dev' && candidate.cwd === 'frontend', candidate?.command)

  // 2. Lanzamiento desacoplado: la llamada debe volver aunque el servidor siga vivo.
  const config: ServiceConfig = { id: 'web', name: 'web', role: 'frontend', tech: 'Node.js', cwd: 'frontend', command: 'node server.js', port: PORT, startTimeoutSec: 30, source: 'frontend/package.json' }
  const logPath = join(base, 'logs', 'web.log')
  mkdirSync(join(base, 'logs'), { recursive: true })
  const started = Date.now()
  const result = await launchProcess($, platform, { key: 'sandbox:web', cwd: join(project, 'frontend'), command: config.command, logPath })
  check('el lanzamiento vuelve sin esperar al servidor', result.isOk && Date.now() - started < 15_000, `${Date.now() - started} ms`)
  if (!result.isOk) throw new Error(result.message)
  const target: ProbeTarget = { id: 'web', pid: result.pid, create: result.create, marker: result.marker }
  launched.push(target)
  const record: ServiceRecord = { pid: result.pid, create: result.create, marker: result.marker, logPath, launchedAt: Date.now() }

  // 3. Starting → Running solo con puerto en escucha dentro del árbol del proceso.
  const first = await probeProcesses($, platform, [target], [])
  const early = deriveStatus({ config, record, probe: first.items[0], now: Date.now() })
  check('mientras no escucha, nunca es Running', early.status !== 'running' || first.items[0]?.ports.includes(PORT) === true, early.status)
  const ready = await waitFor(() => probeProcesses($, platform, [target], []), value => (value.items[0]?.ports.length ?? 0) > 0)
  const running = deriveStatus({ config, record, probe: ready.items[0], now: Date.now() })
  check('Running con el puerto real del árbol', running.status === 'running' && running.port === PORT, `${running.status} :${running.port}`)
  check('el log recibe la salida del servidor', existsSync(logPath) && statSync(logPath).size > 0)

  // 4. Conflicto de puerto: el propietario se identifica sin tocarlo.
  const owners = await probeProcesses($, platform, [], [PORT])
  check('detecta quién ocupa el puerto esperado', owners.owners.some(owner => owner.port === PORT), JSON.stringify(owners.owners[0]))

  // 5. Identidad: un PID con otra identidad no se mata.
  const foreign = Bun.spawn({ cmd: ['node', '-e', 'setTimeout(() => {}, 120000)'], stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  const refused = await killProcess($, platform, { id: 'x', pid: foreign.pid, create: 'otra-hora', marker: 'otro-marcador' })
  await sleep(500)
  check('se niega a matar un proceso ajeno', !refused.isOk && refused.reason === 'foreign' && foreign.exitCode === null)
  foreign.kill()

  // 6. Parada del árbol completo: puerto libre y sin procesos huérfanos.
  const stopped = await killProcess($, platform, target)
  check('Stop devuelve éxito', stopped.isOk, stopped.isOk ? '' : stopped.message)
  const after = await waitFor(() => probeProcesses($, platform, [target], [PORT]), value => !(value.items[0]?.isAlive ?? false))
  check('el proceso raíz terminó', after.items[0]?.isAlive === false)
  check('el puerto quedó libre (sin huérfanos)', !after.owners.some(owner => owner.port === PORT))
  const view = deriveStatus({ config, record: { ...record, stopRequestedAt: Date.now() }, probe: after.items[0], now: Date.now() })
  check('estado final Stopped', view.status === 'stopped', view.status)

  // 7. Sin lanzar nada, el proceso desaparecido se reporta como Error.
  const dead = deriveStatus({ config, record, probe: after.items[0], now: Date.now() })
  check('un proceso que cae solo se reporta como Error', dead.status === 'error', dead.status)
} finally {
  for (const target of launched) await killProcess($, platform, target).catch(() => undefined)
  rmSync(base, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nTodo correcto.' : `\n${failures} comprobación(es) fallaron.`)
process.exit(failures === 0 ? 0 : 1)
