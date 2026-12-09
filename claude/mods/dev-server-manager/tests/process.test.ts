// Pruebas puras de la capa de procesos: estado derivado, parseo del sondeo, scripts y logs.
import { expect, test } from 'claude-code/testing'
import { lastIssue, classify, parseTail } from '../hooks/logs'
import { deriveStatus, pickPort } from '../hooks/proc/status'
import { encodeTargets, parseProbe } from '../hooks/proc/posix'
import { buildCommandLine, launchScript, probeScript } from '../hooks/proc/win32'
import type { ProbeItem } from '../hooks/proc/types'
import { formatUptime, hash, slug, toBase64Utf16 } from '../hooks/util'
import type { ServiceConfig, ServiceRecord } from '../types'

const config: ServiceConfig = { id: 'web', name: 'web', role: 'frontend', tech: 'Vite', cwd: '.', command: 'npm run dev', port: 5173, startTimeoutSec: 60, source: 'package.json' }
const record: ServiceRecord = { pid: 100, create: 'c', marker: 'm', logPath: 'x.log', launchedAt: 1_000_000 }
const probe = (patch: Partial<ProbeItem>): ProbeItem => ({ id: 'web', isAlive: true, isSame: true, ports: [], ...patch })
const status = (input: { record?: ServiceRecord | undefined; probe?: ProbeItem | undefined; now?: number; config?: ServiceConfig }) =>
  deriveStatus({ config: input.config ?? config, record: input.record, probe: input.probe, now: input.now ?? 1_005_000 })

test('sin registro el servicio está detenido', () => {
  expect(status({}).status).toBe('stopped')
})

test('proceso vivo sin puerto en escucha: Starting, no Running', () => {
  expect(status({ record, probe: probe({}) }).status).toBe('starting')
})

test('Running exige un puerto en escucha del árbol; el puerto movido se reporta', () => {
  const running = status({ record, probe: probe({ ports: [5173] }) })
  expect(running.status).toBe('running')
  expect(running.url).toBe('http://localhost:5173')
  const moved = status({ record, probe: probe({ ports: [5174] }) })
  expect(moved.status).toBe('running')
  expect(moved.port).toBe(5174)
  expect(moved.message).toContain('expected :5173')
})

test('sin puerto tras el plazo de arranque: Error con el motivo', () => {
  const view = status({ record, probe: probe({}), now: 1_000_000 + 61_000 })
  expect(view.status).toBe('error')
  expect(view.message).toContain('60s')
})

test('el proceso terminó solo: Error; si lo pidió el usuario: Stopped', () => {
  expect(status({ record, probe: probe({ isAlive: false, isSame: false }) }).status).toBe('error')
  expect(status({ record: { ...record, stopRequestedAt: 1 }, probe: probe({ isAlive: false, isSame: false }) }).status).toBe('stopped')
})

test('un PID reutilizado por otro proceso nunca cuenta como nuestro', () => {
  const view = status({ record, probe: probe({ isAlive: true, isSame: false, ports: [5173] }) })
  expect(view.status).toBe('error')
  expect(view.message).toContain('another process')
})

test('Stop pedido con el proceso aún vivo: Stopping', () => {
  expect(status({ record: { ...record, stopRequestedAt: 1 }, probe: probe({ ports: [5173] }) }).status).toBe('stopping')
})

test('servicio sin puerto (port: null): Running tras un margen con el proceso vivo', () => {
  const worker = { ...config, port: null }
  expect(status({ config: worker, record, probe: probe({}), now: 1_001_000 }).status).toBe('starting')
  expect(status({ config: worker, record, probe: probe({}), now: 1_004_000 }).status).toBe('running')
})

test('pickPort prefiere el esperado y si no el menor', () => {
  expect(pickPort([8081, 8080], 8081)).toBe(8081)
  expect(pickPort([9000, 8080], 3000)).toBe(8080)
  expect(pickPort([], 3000)).toBeUndefined()
  // Un depurador no es el servidor HTTP.
  expect(pickPort([5005, 8080], 8080)).toBe(8080)
  expect(pickPort([5005, 9229], 3000)).toBeUndefined()
})

test('POSIX: codifica objetivos y parsea la salida del sondeo', () => {
  expect(encodeTargets([{ id: 'web', pid: 7, create: 'Tue Dec  9 10:00:00 2026', marker: 'devsrv:abc' }])).toBe('web|7|Tue Dec  9 10:00:00 2026|devsrv:abc')
  const parsed = parseProbe('T|web|1|1|5173,24678,\nT|api|1|0|\nO|8080|4242|java\nruido\n')
  expect(parsed.items).toEqual([
    { id: 'web', isAlive: true, isSame: true, ports: [5173, 24678] },
    { id: 'api', isAlive: true, isSame: false, ports: [] },
  ])
  expect(parsed.owners).toEqual([{ port: 8080, pid: 4242, name: 'java' }])
})

test('Windows: la línea de comandos redirige a un log entre comillas y el marcador es esa ruta', () => {
  const logPath = 'C:\\Users\\me\\data\\logs\\p-web.log'
  const line = buildCommandLine('npm run dev', logPath)
  expect(line).toBe('cmd.exe /d /s /c "(npm run dev) > "C:\\Users\\me\\data\\logs\\p-web.log" 2>&1"')
  expect(line.includes(logPath)).toBe(true)
})

test('Windows: los scripts escapan comillas simples y no interpolan datos sin escapar', () => {
  const script = launchScript({ key: 'k', cwd: "C:\\Users\\O'Neil\\app", command: "echo 'hi'", logPath: 'C:\\l.log' })
  expect(script).toContain("C:\\Users\\O''Neil\\app")
  expect(script).toContain("echo ''hi''")
  const probeText = probeScript([{ id: 'a', pid: 1, create: 'x', marker: "it's" }], [3000])
  expect(probeText).toContain("it''s")
  expect(probeText).toContain('Get-NetTCPConnection')
  // Comillas tipográficas: PowerShell las trata como comilla simple y deben duplicarse.
  expect(launchScript({ key: 'k', cwd: 'C:\\John\u2019s', command: 'x', logPath: 'l' })).toContain('John\u2019\u2019s')
})

test('base64 UTF-16LE (-EncodedCommand)', () => {
  // "hi" en UTF-16LE: 68 00 69 00 → aABpAA==
  expect(toBase64Utf16('hi')).toBe('aABpAA==')
})

test('utilidades: hash estable, slug y duración', () => {
  expect(hash('a')).toBe(hash('a'))
  expect(hash('a')).not.toBe(hash('b'))
  expect(slug('Apps/Web (Next.js)')).toBe('apps-web-next-js')
  expect(formatUptime(14_000)).toBe('0:14')
  expect(formatUptime(12 * 60_000)).toBe('12m')
  expect(formatUptime(3 * 3600_000)).toBe('3h00')
})

test('logs: clasifica, limpia ANSI y barras de progreso, descarta la línea cortada', () => {
  expect(classify('ERROR in ./src/main.ts')).toBe('error')
  expect(classify('Warning: deprecated API')).toBe('warn')
  expect(classify('compiled successfully')).toBe('info')
  const lines = parseTail('parcial\n\u001b[32mready\u001b[0m\nprogress 10%\rprogress 100%\n\nError: EADDRINUSE :::3000\n', true)
  expect(lines.map(line => line.text)).toEqual(['ready', 'progress 100%', 'Error: EADDRINUSE :::3000'])
  expect(lastIssue(lines)).toBe('Error: EADDRINUSE :::3000')
})

test('logs: el tamaño visible está acotado', () => {
  const raw = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n')
  const lines = parseTail(raw, false)
  expect(lines.length).toBe(400)
  expect(lines[lines.length - 1]?.text).toBe('line 999')
})
