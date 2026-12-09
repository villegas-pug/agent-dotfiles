// Reglas deterministas de detección por carpeta. Portan la tabla de
// codex/skills/start-dev-servers/references/frameworks.md: de lo más específico a lo más genérico.
// Solo se construyen comandos a partir de nombres de script o de wrappers conocidos; el cuerpo de
// los scripts del proyecto nunca se ejecuta por su cuenta ni se interpola.
import type { Alternative, Candidate, Role, Unresolved } from '../../types'
import { portFromAngularJson, portFromEnv, portFromScript, portFromSpring, portFromViteConfig } from './ports'

export type DirInfo = {
  /** Carpeta relativa a la raíz del proyecto, con «/» (`.` para la raíz). */
  dir: string
  /** Nombres de todas las entradas de la carpeta (archivos y subcarpetas). */
  files: ReadonlySet<string>
  /** Archivos de la raíz del proyecto: un lockfile de la raíz cubre a los paquetes del monorepo. */
  rootFiles: ReadonlySet<string>
  isWindows: boolean
  /** Lee un archivo relativo a la carpeta; null si no existe. */
  read: (relative: string) => Promise<string | null>
}

export type DirResult = { candidates: Candidate[]; unresolved: Unresolved | null }

type PackageJson = {
  name?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  workspaces?: unknown
}

const SAFE_SCRIPT = /^[A-Za-z0-9:_.-]+$/
const RUN_SCRIPTS = ['dev', 'start', 'serve', 'start:dev', 'watch']
const JVM_TIMEOUT = 120
const DEFAULT_TIMEOUT = 60

type NodeRule = {
  tech: (deps: Set<string>) => string
  role: Role
  /** Dependencias (o archivos) que activan la regla. */
  deps?: string[]
  files?: string[]
  scripts: string[]
  port?: number
}

const NODE_RULES: NodeRule[] = [
  { tech: () => 'Angular', role: 'frontend', deps: ['@angular/core'], files: ['angular.json'], scripts: ['start', 'serve', 'dev'], port: 4200 },
  { tech: () => 'Next.js', role: 'frontend', deps: ['next'], scripts: ['dev'], port: 3000 },
  { tech: () => 'Nuxt', role: 'frontend', deps: ['nuxt'], scripts: ['dev'], port: 3000 },
  { tech: () => 'Astro', role: 'frontend', deps: ['astro'], scripts: ['dev'], port: 4321 },
  { tech: () => 'SvelteKit', role: 'frontend', deps: ['@sveltejs/kit'], scripts: ['dev'], port: 5173 },
  { tech: () => 'Remix', role: 'frontend', deps: ['@remix-run/dev', '@react-router/dev'], scripts: ['dev'], port: 5173 },
  { tech: () => 'NestJS', role: 'backend', deps: ['@nestjs/core'], scripts: ['start:dev', 'dev', 'start'], port: 3000 },
  {
    tech: deps => (deps.has('react') ? 'React (Vite)' : deps.has('vue') ? 'Vue (Vite)' : deps.has('svelte') ? 'Svelte (Vite)' : 'Vite'),
    role: 'frontend',
    deps: ['vite'],
    scripts: ['dev', 'start'],
    port: 5173,
  },
  { tech: () => 'Vue CLI', role: 'frontend', deps: ['@vue/cli-service'], scripts: ['serve', 'dev'], port: 8080 },
  { tech: () => 'React (CRA)', role: 'frontend', deps: ['react-scripts'], scripts: ['start'], port: 3000 },
  {
    tech: deps => `Node.js (${['express', 'fastify', 'koa', 'hono', '@hapi/hapi'].find(name => deps.has(name))?.replace('@hapi/', '')})`,
    role: 'backend',
    deps: ['express', 'fastify', 'koa', 'hono', '@hapi/hapi'],
    scripts: ['dev', 'start:dev', 'start'],
  },
]

type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

function packageManager(files: ReadonlySet<string>, rootFiles: ReadonlySet<string>): PackageManager {
  for (const set of [files, rootFiles]) {
    if (set.has('pnpm-lock.yaml')) return 'pnpm'
    if (set.has('yarn.lock')) return 'yarn'
    if (set.has('bun.lockb') || set.has('bun.lock')) return 'bun'
    if (set.has('package-lock.json')) return 'npm'
  }
  return 'npm'
}

function runScript(manager: PackageManager, script: string): string {
  return manager === 'yarn' ? `yarn ${script}` : `${manager} run ${script}`
}

function parseJson<T>(text: string | null): T | null {
  if (!text) return null
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

async function readFirst(info: DirInfo, names: string[]): Promise<string | null> {
  for (const name of names) {
    if (!info.files.has(name) && !name.includes('/')) continue
    const text = await info.read(name)
    if (text !== null) return text
  }
  return null
}

const VITE_CONFIGS = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts']

async function nodeResult(info: DirInfo): Promise<DirResult> {
  const pkg = parseJson<PackageJson>(await info.read('package.json'))
  if (!pkg) return { candidates: [], unresolved: { dir: info.dir, manifests: ['package.json'] } }
  const deps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})])
  const scripts = pkg.scripts ?? {}
  const manager = packageManager(info.files, info.rootFiles)
  const source = info.dir === '.' ? 'package.json' : `${info.dir}/package.json`

  const rule = NODE_RULES.find(item => item.deps?.some(dep => deps.has(dep)) || item.files?.some(file => info.files.has(file)))
  const generic = rule ?? genericNodeRule(deps, scripts)
  // Primero los scripts propios del framework; si el proyecto no los define, los habituales.
  // Con framework conocido solo se admiten sus scripts y `dev`: caer a `start` lanzaría el modo producción.
  const pool = rule ? [...rule.scripts, 'dev'] : [...(generic?.scripts ?? []), ...RUN_SCRIPTS]
  const chosen = pool.find(name => name in scripts && SAFE_SCRIPT.test(name))
  if (!generic || !chosen) {
    // Hay package.json con scripts, pero ninguno que las reglas sepan identificar como servidor.
    return { candidates: [], unresolved: Object.keys(scripts).length > 0 ? { dir: info.dir, manifests: ['package.json'] } : null }
  }

  const alternatives: Alternative[] = RUN_SCRIPTS.filter(name => name !== chosen && name in scripts && SAFE_SCRIPT.test(name)).map(name => ({
    label: name,
    command: runScript(manager, name),
  }))
  const body = scripts[chosen]
  const port = portFromScript(body) ?? (await configuredPort(info, rule)) ?? generic.port
  return {
    candidates: [
      {
        ...base(info.dir, generic.tech(deps), generic.role, source),
        command: runScript(manager, chosen),
        port,
        startTimeoutSec: DEFAULT_TIMEOUT,
        alternatives,
        ...(body ? { scriptBody: body } : {}),
      },
    ],
    unresolved: null,
  }
}

function genericNodeRule(deps: Set<string>, scripts: Record<string, string>): NodeRule | null {
  if (!RUN_SCRIPTS.some(name => name in scripts)) return null
  const isFrontend = deps.has('react') || deps.has('vue') || deps.has('svelte') || deps.has('preact')
  return {
    tech: () => (deps.has('react') ? 'React' : deps.has('vue') ? 'Vue' : deps.has('svelte') ? 'Svelte' : 'Node.js'),
    role: isFrontend ? 'frontend' : 'backend',
    scripts: ['dev', 'start', 'serve', 'start:dev'],
  }
}

/** Puerto declarado en la configuración propia del framework (angular.json, vite.config, .env). */
async function configuredPort(info: DirInfo, rule: NodeRule | undefined): Promise<number | undefined> {
  if (rule?.deps?.includes('@angular/core')) {
    const angular = portFromAngularJson(await info.read('angular.json'))
    if (angular) return angular
  }
  const vite = portFromViteConfig(await readFirst(info, VITE_CONFIGS))
  if (vite) return vite
  return portFromEnv(await readFirst(info, ['.env.development', '.env']))
}

function base(dir: string, tech: string, role: Role, source: string) {
  const folder = dir === '.' ? '' : dir.split('/').pop() ?? ''
  return {
    id: '',
    name: folder || role,
    role,
    tech,
    cwd: dir,
    source,
    isIncluded: true,
  }
}

// ── JVM ────────────────────────────────────────────────────────────────────────────────────────

function wrapper(info: DirInfo, kind: 'maven' | 'gradle'): string {
  if (kind === 'maven') {
    if (info.isWindows && info.files.has('mvnw.cmd')) return '.\\mvnw.cmd'
    if (!info.isWindows && info.files.has('mvnw')) return './mvnw'
    return 'mvn'
  }
  if (info.isWindows && info.files.has('gradlew.bat')) return '.\\gradlew.bat'
  if (!info.isWindows && info.files.has('gradlew')) return './gradlew'
  return 'gradle'
}

async function jvmResult(info: DirInfo): Promise<DirResult> {
  const manifests: string[] = []
  const found: Candidate[] = []
  const pom = info.files.has('pom.xml') ? await info.read('pom.xml') : null
  const gradleName = ['build.gradle.kts', 'build.gradle'].find(name => info.files.has(name))
  const gradle = gradleName ? await info.read(gradleName) : null
  if (pom !== null) manifests.push('pom.xml')
  if (gradle !== null && gradleName) manifests.push(gradleName)

  const props = await info.read('src/main/resources/application.properties')
  const yaml = (await info.read('src/main/resources/application.yml')) ?? (await info.read('src/main/resources/application.yaml'))
  const port = (framework: 'spring' | 'quarkus'): number => (framework === 'spring' ? portFromSpring(props, yaml) : undefined) ?? 8080
  const prefix = info.dir === '.' ? '' : `${info.dir}/`

  const add = (tech: string, source: string, command: string, framework: 'spring' | 'quarkus') =>
    found.push({
      ...base(info.dir, tech, 'backend', `${prefix}${source}`),
      command,
      port: port(framework),
      startTimeoutSec: JVM_TIMEOUT,
      alternatives: [],
    })

  if (pom !== null && /spring-boot/.test(pom)) add('Spring Boot', 'pom.xml', `${wrapper(info, 'maven')} spring-boot:run`, 'spring')
  else if (pom !== null && /quarkus/.test(pom)) add('Quarkus', 'pom.xml', `${wrapper(info, 'maven')} quarkus:dev`, 'quarkus')
  if (gradle !== null && gradleName) {
    if (/org\.springframework\.boot/.test(gradle)) add('Spring Boot', gradleName, `${wrapper(info, 'gradle')} bootRun`, 'spring')
    else if (/quarkus/.test(gradle)) add('Quarkus', gradleName, `${wrapper(info, 'gradle')} quarkusDev`, 'quarkus')
  }
  // Una sola alternativa JVM por carpeta: si hay Maven y Gradle, gana el primero (Maven).
  const first = found[0]
  if (first) return { candidates: [first], unresolved: null }
  return { candidates: [], unresolved: manifests.length ? { dir: info.dir, manifests } : null }
}

// ── Python ─────────────────────────────────────────────────────────────────────────────────────

function pythonExecutable(info: DirInfo): string {
  for (const venv of ['.venv', 'venv']) {
    if (info.files.has(venv)) return info.isWindows ? `${venv}\\Scripts\\python.exe` : `${venv}/bin/python`
  }
  return info.isWindows ? 'python' : 'python3'
}

const ASGI_ENTRIES: Array<{ file: string; module: string }> = [
  { file: 'main.py', module: 'main' },
  { file: 'app.py', module: 'app' },
  { file: 'app/main.py', module: 'app.main' },
  { file: 'src/main.py', module: 'src.main' },
]

async function pythonResult(info: DirInfo): Promise<DirResult> {
  const manifests = ['pyproject.toml', 'requirements.txt', 'manage.py', 'Pipfile'].filter(name => info.files.has(name))
  if (manifests.length === 0) return { candidates: [], unresolved: null }
  const python = pythonExecutable(info)
  const prefix = info.dir === '.' ? '' : `${info.dir}/`

  if (info.files.has('manage.py')) {
    return {
      candidates: [{ ...base(info.dir, 'Django', 'backend', `${prefix}manage.py`), command: `${python} manage.py runserver`, port: 8000, startTimeoutSec: DEFAULT_TIMEOUT, alternatives: [] }],
      unresolved: null,
    }
  }
  const requirements = [await info.read('requirements.txt'), await info.read('pyproject.toml'), await info.read('Pipfile')].filter(Boolean).join('\n').toLowerCase()
  const source = manifests.find(name => name !== 'manage.py') ?? manifests[0] ?? 'pyproject.toml'

  if (/\bfastapi\b/.test(requirements)) {
    for (const entry of ASGI_ENTRIES) {
      const text = await info.read(entry.file)
      if (text !== null && /FastAPI\s*\(/.test(text)) {
        return {
          candidates: [{ ...base(info.dir, 'FastAPI', 'backend', `${prefix}${source}`), command: `${python} -m uvicorn ${entry.module}:app --reload`, port: 8000, startTimeoutSec: DEFAULT_TIMEOUT, alternatives: [] }],
          unresolved: null,
        }
      }
    }
  }
  if (/\bflask\b/.test(requirements)) {
    const entry = ['app.py', 'wsgi.py', 'main.py'].find(name => info.files.has(name))
    if (entry) {
      return {
        candidates: [{ ...base(info.dir, 'Flask', 'backend', `${prefix}${source}`), command: `${python} -m flask --app ${entry.replace(/\.py$/, '')} run --debug`, port: 5000, startTimeoutSec: DEFAULT_TIMEOUT, alternatives: [] }],
        unresolved: null,
      }
    }
  }
  return { candidates: [], unresolved: { dir: info.dir, manifests } }
}

/** Evalúa todas las reglas sobre una carpeta. Un manifiesto que ninguna regla reconoce queda como «no resuelto». */
export async function detectDir(info: DirInfo): Promise<DirResult> {
  const candidates: Candidate[] = []
  const unresolved: string[] = []
  const merge = (result: DirResult) => {
    candidates.push(...result.candidates)
    if (result.unresolved) unresolved.push(...result.unresolved.manifests)
  }
  if (info.files.has('pom.xml') || info.files.has('build.gradle') || info.files.has('build.gradle.kts')) merge(await jvmResult(info))
  if (info.files.has('manage.py') || info.files.has('pyproject.toml') || info.files.has('requirements.txt') || info.files.has('Pipfile')) {
    merge(await pythonResult(info))
  }
  if (info.files.has('package.json')) merge(await nodeResult(info))
  // Si otra regla de la misma carpeta ya resolvió un servicio, los manifiestos sueltos no son una incógnita.
  return { candidates, unresolved: candidates.length === 0 && unresolved.length > 0 ? { dir: info.dir, manifests: [...new Set(unresolved)] } : null }
}

/** ¿El package.json declara workspaces? Su raíz solo orquesta paquetes y no se ofrece como servicio. */
export function hasWorkspaces(packageJson: string | null): boolean {
  return Boolean(parseJson<PackageJson>(packageJson)?.workspaces)
}
