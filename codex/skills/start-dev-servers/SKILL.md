---
name: start-dev-servers
description: Detecta apps frontend y backend del proyecto actual y levanta en desarrollo solo las seleccionadas, sin duplicar las que ya corren. Usar solo al invocar /start-servers en OpenCode, /start-dev-servers en Claude Code, $start-dev-servers en Codex o al solicitar expresamente este flujo.
license: MIT
---

# Start Dev Servers

Skill para Windows con PowerShell 7+. OpenCode dispone de `/start-servers`; Codex puede invocar `$start-dev-servers` y Claude Code `/start-dev-servers`. No levantes servidores al cargar la skill ni por una mención genérica de ejecutar o probar. Invocar esta skill autoriza a levantar **solo las apps que el usuario selecciona**; no autoriza builds, pruebas, contenedores ni instalaciones.

## Acciones

- Sin argumentos o con `list`: detecta apps y muestra la tabla `App | Ruta | Framework | Comando | Puerto | Estado`, sin lanzar nada. Después pregunta cuáles levantar (una, varias o todas).
- `up <app|ruta> [...]`: verifica y levanta solo las apps indicadas.
- `up-all`: solo si el usuario lo pidió expresamente; muestra la tabla y pide confirmación de la lista completa.
- Argumentos no reconocidos: informa opciones y detente. No transformes texto libre en comandos.

## Detección

1. Parte del directorio de trabajo actual. Recorre hasta profundidad 3 y **omite** `node_modules`, `dist`, `build`, `out`, `target`, `.git`, `.next`, `.nuxt`, `.angular`, `.svelte-kit`, `coverage`, `vendor` y `bin`/`obj`. Cada carpeta con un marcador es una app; un monorepo (`workspaces`, `pnpm-workspace.yaml`, `nx.json`, `turbo.json`) se lista por paquete.
2. Identifica framework, comando, puerto por defecto y flag de puerto estricto con [references/frameworks.md](references/frameworks.md). Respeta el orden de precedencia de esa tabla (Next antes que React, Nuxt antes que Vue, Nest antes que Express).
3. Comando Node: el primer script existente entre `start:dev`, `dev`, `serve` y `start`, ejecutado con el gestor del lockfile (`pnpm-lock.yaml` → `pnpm`, `yarn.lock` → `yarn`, `bun.lockb`/`bun.lock` → `bun`, si no `npm run`). Java: usa el wrapper (`mvnw.cmd`, `gradlew.bat`) antes que `mvn`/`gradle` globales.
4. Puerto esperado, en este orden: `--port`/`-p` en el script; `angular.json` → `projects.<app>.architect.serve.options.port`; `server.port` en `vite.config.*`/`nuxt.config.*`; `PORT` en `.env`/`.env.development`; `server.port` en `src/main/resources/application{,-dev}.{properties,yml}`. Si nada lo define, usa el puerto por defecto de la tabla y márcalo como «(por defecto)». Si el puerto depende de código que no puedes leer con seguridad, dilo.
5. Si no reconoces el framework o hay varios comandos plausibles, informa y pregunta. No adivines.

Lee solo archivos de configuración; no ejecutes CLIs del framework para descubrir datos.

## Verificación previa

Antes de lanzar cada app seleccionada:

1. **Dependencias**: si falta `node_modules` (o el wrapper Java y la herramienta global), informa y pregunta. **Nunca** ejecutes `npm install`, `pnpm install`, `mvn install` ni equivalentes por iniciativa propia.
2. **Puerto**: comprueba si alguien escucha.

```powershell
$listener = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
    $owner | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine
}
```

3. **Puerto ocupado**: compara `CommandLine` y `ExecutablePath` del proceso (y de su padre, si el listener es un hijo de `node`/`java`) con la ruta de la app.
   - Coincide: informa que **la app ya está desplegada** con `PID | Puerto | Comando` y no la lances. Ofrece detenerla para levantarla en esta sesión.
   - No coincide o no puedes comprobarlo: informa un **conflicto de puerto** con el proceso ajeno y no lances la app.
4. **Nunca** lances en otro puerto. Si el framework tiene flag estricto (por ejemplo `--strictPort` en Vite), pásalo para que falle en vez de moverse. Si un CLI preguntaría interactivamente por otro puerto, no lo lances con el puerto ocupado.

## Detención delegada

Si el usuario acepta detener la instancia existente, carga o invoca `kill-session-processes` con `kill <PID>` y sigue sus reglas: volverá a pedir confirmación y puede rechazar el PID por sus filtros (intervalos de puerto, procesos excluidos). Si lo rechaza o falla, informa y detente para esa app; no termines procesos por tu cuenta. Tras la detención, revalida que el puerto esté libre antes de lanzar.

## Lanzamiento

- **Claude Code**: ejecuta el comando con `run_in_background` desde el directorio de la app (`Set-Location`/`cd` en el mismo comando). No uses `sleep` en primer plano.
- **Codex, OpenCode u otros arneses sin modo en segundo plano**: nunca lances el servidor en primer plano, porque bloquea la sesión. Usa un proceso oculto con log:

```powershell
$logDir = Join-Path $env:TEMP 'start-dev-servers'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$proc = Start-Process pwsh -WindowStyle Hidden -PassThru -WorkingDirectory $appPath `
    -RedirectStandardOutput (Join-Path $logDir "$appName.log") `
    -RedirectStandardError (Join-Path $logDir "$appName.err.log") `
    -ArgumentList '-NoProfile', '-Command', $command
```

- **Disponibilidad**: espera a que el puerto esperado pase a `Listen`, sondeando cada pocos segundos hasta unos 120 s (Java puede tardar más; informa si se agota). No decidas por líneas del log. Si el proceso termina antes, muestra las últimas líneas del log de errores y detente para esa app.
- Lanza las apps seleccionadas una a una; si una falla, informa y continúa con las demás.

## Informe final

Tabla `App | URL | Puerto | PID | Log | Estado` con las apps levantadas, las ya desplegadas, los conflictos y las omitidas. Indica que pueden detenerse con `/kill-session-processes` (`/kill-servers` en OpenCode, `$kill-session-processes` en Codex).

No ejecutes esta skill como efecto de instalar dotfiles, comparar skills o leer instrucciones.
