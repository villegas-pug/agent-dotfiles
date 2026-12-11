# agent-dotfiles

Dotfiles versionados para **OpenCode**, **Codex CLI** y **Claude Code CLI** en Windows. El clon desde el que se invoca `install.ps1` es la fuente de la instalación local. Las configuraciones enlazadas pueden contener proveedores, MCP y credenciales literales; las sesiones y los plugins de cada máquina no se enlazan.

## Estructura

```text
AGENTS.md                 Reglas globales compartidas por los tres arneses
install.ps1               Instalación y auditoría de enlaces (PowerShell 7+)
opencode/commands/        Comandos slash propios de OpenCode
opencode/skills/          Skills propias y compartidas con Claude Code
opencode/agents/          Agentes Markdown con frontmatter de OpenCode
opencode/plugins/         Plugins de OpenCode (session-rename.ts: tool session_rename)
opencode/themes/          Temas de OpenCode
codex/skills/             Skills de Codex, espejos semánticos de las compatibles
codex/agents/             Agentes TOML de Codex
codex/config.toml         Configuración global de Codex y servidores MCP
claude/agents/            Agentes Markdown con frontmatter de Claude Code (Explore, code-reviewer, test-runner)
claude/rules/             Reglas globales exclusivas de Claude Code (orquestación y ahorro de tokens)
claude/commands/          Comandos slash nativos de Claude Code (adaptaciones de OpenCode)
claude/statusline.js      Status line HUD con marco de Claude Code (Node, requiere Nerd Font)
claude/claude.json        Configuración global y servidores MCP de Claude Code
claude/mods/gitflow/      Mod GitFlow: asistente Git en la terminal de Claude Code
claude/mods/dev-server-manager/  Mod Dev Server Manager: servidores de desarrollo (frontend y backend) desde un panel
herdr/config.toml         Configuración portable del multiplexor herdr
powershell/               Perfil de PowerShell 7, tema oh-my-posh, modules.json y fragmento de Windows Terminal
```

Claude Code invoca las skills directamente con `/nombre`. Por convención, **toda skill de `opencode/skills/` es compartida por defecto** y se enlaza individualmente a `~/.claude/skills/<nombre>/`; OpenCode también la descubre allí. No se crean copias bajo `claude/skills/`. Las skills que jamás deban presentarse a Claude se listan en `$openCodeOnly` dentro de `install.ps1` y se enlazan solo en `~/.config/opencode/skills/`. Añadir una skill compartida no requiere editar el script: basta crear su directorio y reinstalar.

## Instalación en otra PC

1. Clona este repositorio en cualquier ruta de Windows.
2. Usa PowerShell **7+** y activa el Modo Desarrollador para permitir enlaces simbólicos.
3. Desde el clon, inspecciona y después instala:

```powershell
.\install.ps1 -DryRun
.\install.ps1
.\install.ps1 -Doctor
```

La ejecución normal **reemplaza sin respaldos** los archivos y directorios existentes en las rutas mapeadas. `-DryRun` indica exactamente cuáles sustituiría; los archivos reales contenidos en esas rutas dejarán de existir. No se crea ningún `.bak-*`. Si una fuente requerida falta en el clon, el instalador detiene la instalación antes de reemplazar destinos. `-Force` se acepta por compatibilidad con invocaciones anteriores, con el mismo comportamiento que la ejecución normal y sin respaldos.

| Parámetro | Efecto |
|---|---|
| `-DryRun` | Muestra creaciones y sustituciones sin modificar nada |
| Ninguno | Crea o corrige los enlaces a este clon; es idempotente |
| `-Doctor` | Comprueba si cada enlace apunta a la fuente correcta de este clon |
| `-Uninstall` | Quita únicamente enlaces que aún apuntan a este clon; conserva los archivos reales |
| `-Uninstall -DryRun` | Muestra los enlaces que se quitarían |

El script solo instala las rutas que mapea. No reemplaza enteros `~/.codex/`, `~/.config/opencode/` ni `~/.claude/`. En particular, conserva `~/.claude/skills/synced/` (descargas gestionadas por Claude), credenciales y sesiones. Una skill compartida se instala una vez bajo `~/.claude/skills/<nombre>/` y OpenCode también la descubre allí: evita registrar dos skills con el mismo nombre. Las skills exclusivas de OpenCode van bajo `~/.config/opencode/skills/<nombre>/`.

### Rutas de reglas y agentes

| Fuente en el clon | Destino en la máquina |
|---|---|
| `AGENTS.md` | `~/.codex/AGENTS.md` |
| `AGENTS.md` | `~/.config/opencode/AGENTS.md` |
| `AGENTS.md` | `~/.claude/CLAUDE.md` |
| `codex/agents/`, `codex/skills/` | `~/.codex/agents/`, `~/.codex/skills/` |
| `opencode/agents/`, `opencode/commands/`, `opencode/themes/` | `~/.config/opencode/agents/`, `commands/`, `themes/` |
| `opencode/plugins/session-rename.ts` | `~/.config/opencode/plugins/session-rename.ts` (solo este archivo) |
| `claude/agents/` | `~/.claude/agents/` |
| `claude/rules/` | `~/.claude/rules/` |
| `claude/commands/` | `~/.claude/commands/` |
| `claude/statusline.js` | `~/.claude/statusline.js` |
| `claude/mods/<mod>` | `~/.claude/mods/<mod>` | Un enlace por mod (cada carpeta con `.claude-plugin/plugin.json`); `claude/settings.json` los carga con `CLAUDE_CODE_PLUGIN_DIRS` (ver «Mod GitFlow») |
| `claude/settings.json`, `opencode/opencode.jsonc`, `opencode/dcp.jsonc` | Ver «Archivos de configuración» |

### Archivos de configuración

Las configuraciones se administran en el clon y los destinos son enlaces a archivos completos. Pueden contener claves literales: cualquier persona con acceso al repositorio o a su historial podrá leerlas. Antes de publicar, revisa expresamente la visibilidad del repositorio y sus cambios. No se registran rutas dependientes de una instalación concreta cuando impiden la portabilidad.

| Fuente en el clon | Destino | Notas |
|---|---|---|
| `claude/settings.json` | `~/.claude/settings.json` | Incluye la `statusLine` (requiere `node` y `git` en el PATH de Git Bash) y `CLAUDE_CODE_PLUGIN_DIRS` con la ruta de cada mod de `claude/mods` |
| `claude/claude.json` | `~/.claude.json` | Configuración global y MCP; Claude también puede guardar aquí estado de proyectos y cachés |
| `codex/config.toml` | `~/.codex/config.toml` | Configuración global y MCP; requiere revisar y migrar la configuración anterior |
| `opencode/opencode.jsonc` | `~/.config/opencode/opencode.jsonc` | La clave de Context7 aún requiere configuración; el bloque comentado usa `<USERPROFILE>` |
| `opencode/dcp.jsonc` | `~/.config/opencode/dcp.jsonc` | Solo `$schema` |
| `herdr/config.toml` | `%APPDATA%\herdr\config.toml` | Ver «herdr» |
| `powershell/Microsoft.PowerShell_profile.ps1` | `$PROFILE.CurrentUserCurrentHost` | Ver «PowerShell» |
| `powershell/themes/jandedobbeleer.omp.json` | `%LOCALAPPDATA%\oh-my-posh\themes\jandedobbeleer.omp.json` | Solo el archivo; ver «PowerShell» |

No se enlazan `~/.config/opencode/tui.jsonc` (referencia el plugin `herdr-tui-session.js`, generado por herdr), los directorios `plugins/`, `node_modules` ni `hooks.json`. De los plugins de OpenCode solo se versiona `session-rename.ts`.

La instalación normal sustituye `~/.codex/config.toml` y `~/.claude.json` existentes por enlaces al clon **sin respaldo ni fusión**. La migración de los archivos originales no es completa: se trasladaron preferencias seleccionadas y el MCP de Power BI, pero no necesariamente el estado de proyectos, cachés, credenciales de sesión ni integraciones con rutas específicas de esta máquina. Antes de instalar, compara y migra lo que desees conservar a `codex/config.toml` y `claude/claude.json`. Inspecciona todos los reemplazos con `.\install.ps1 -DryRun`. `-Skip codex/config.toml` o `-Skip claude/claude.json` permite omitir cada archivo.

El MCP `node_repl` de una instalación de Codex puede depender de rutas versionadas de WindowsApps y no se incluye en la configuración portable. `powerbi-modeling-mcp` requiere `npx` y sus dependencias; una dependencia ausente puede impedir el uso de ese MCP. Las aplicaciones pueden escribir estado local en los archivos enlazados o reemplazarlos y romper el enlace: revisa `git diff` y usa `-Doctor`. El comportamiento ante rutas inexistentes y la conservación de enlaces por cada harness no se han verificado.

REA está registrado mediante `npx` con la versión `rea-agents@7.0.0` en los tres archivos. En OpenCode permanece desactivado para evitar su arranque automático; cambia `disabled` a `false` cuando quieras usarlo. Al iniciarse, `npx` puede descargar y ejecutar el paquete y resolver ejecutables del proyecto actual: usa directorios de confianza y ten disponibles Node.js y npm. Esta configuración no instala motores de análisis nativo ni garantiza que el MCP se conecte; la skill instalada puede describir funciones de versiones posteriores.

Estos enlaces apuntan al clon: **editar el archivo de destino edita el repo**, y los cambios aparecen en `git diff`. Claude Code reescribe `settings.json` (por ejemplo con `/effort`); si el enlace dejara de serlo, `install.ps1 -Doctor` lo avisa. Antes de commitear, revisa que no se hayan acumulado permisos con rutas absolutas ni claves de plugins locales. `-Uninstall` sustituye estos enlaces por una **copia** del contenido, para no dejar a la herramienta sin configuración.

### herdr

Solo se versiona `config.toml` (UI, sidebar, tema, notificaciones, `terminal.new_cwd`). Se enlaza **el archivo**, nunca el directorio `%APPDATA%\herdr\`, que contiene sockets, logs, `session.json` y `session-snapshots/`. Tampoco se versionan `%LOCALAPPDATA%\herdr\` (caché de detección de agentes), `~/.herdr/` (binario y worktrees) ni las máquinas SSH guardadas.

Los scripts de integración (`~/.claude/hooks/herdr-agent-state.ps1`, `~/.codex/herdr-agent-state.ps1`, `~/.config/opencode/plugins/herdr-agent-state.js`) los administra herdr y se regeneran por máquina. `claude/settings.json` sí registra el hook `SessionStart`, con ruta `$HOME/...` para ser portable; el script termina sin efecto fuera de un pane de herdr.

En una PC nueva, tras `install.ps1`:

```powershell
herdr integration install claude   # y codex / opencode según uso
herdr server reload-config
```

`herdr integration install claude` reescribe el hook de `settings.json` con la ruta absoluta del usuario: revisa `git diff` y restaura la forma `$HOME/.claude/hooks/herdr-agent-state.ps1` antes de commitear. En Linux, macOS o WSL herdr lee `~/.config/herdr/config.toml`; el instalador solo cubre Windows.

### PowerShell

El perfil se versiona tal cual y asume `oh-my-posh` y los módulos de `powershell/modules.json` (solo nombre y versión; no se copian los módulos). **La instalación reemplaza sin respaldo el perfil existente**: en una PC con perfil propio, guárdalo antes o usa `-Skip powershell/Microsoft.PowerShell_profile.ps1`. Sin las dependencias, cada sesión de pwsh mostrará errores de importación.

En una PC nueva, antes de `install.ps1`:

```powershell
winget install JanDeDobbeleer.OhMyPosh
# Fuentes: FiraCode Nerd Font y MesloLGS NF (no se versionan)
Get-Content powershell/modules.json | ConvertFrom-Json | ForEach-Object { Install-Module $_.name -RequiredVersion $_.version -Scope CurrentUser -Force }
```

**Con Dotfiles Manager** (menú **PowerShell**, solo en Windows, o el paso equivalente del asistente de equipo nuevo) no hace falta nada de lo anterior a mano: audita `oh-my-posh`, los módulos y las fuentes, y con «Instalar faltantes» instala lo pendiente tras mostrar la lista y pedir confirmación («Configurar todo» añade los enlaces, con una confirmación por etapa).

**Fuentes (`powershell/fonts/`)**: deja ahí los `.ttf`, `.otf` y `.ttc` (admite subcarpetas, p. ej. `powershell/fonts/FiraCode/`; los nombres de archivo no deben repetirse). La app instala todas **por usuario, sin administrador**: las copia a `%LOCALAPPDATA%\Microsoft\Windows\Fonts` y las registra en `HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Fonts`. Es idempotente (compara nombre y hash) y **nunca desinstala** ninguna fuente. Reinicia las apps que ya estuvieran abiertas para ver las nuevas. Si la carpeta no existe o está vacía, la app muestra «Sin fuentes en el repo» y sigue.

`powershell/windows-terminal.fragment.json` es solo el fragmento (fuentes y perfil de pwsh) para fusionar a mano en el `settings.json` de Windows Terminal; el archivo completo contiene perfiles propios de cada equipo y no se enlaza.

### Modelos y subagentes de Claude Code

`claude/settings.json` fija `"model": "opusplan"`: Opus planifica en plan mode y Sonnet implementa. `modelSettings` define el esfuerzo por modelo. Los subagentes de `claude/agents/` fijan su propio `model` y `effort` en el frontmatter (no definas `CLAUDE_CODE_EFFORT_LEVEL` ni `CLAUDE_CODE_SUBAGENT_MODEL`: anularían esos valores):

| Agente | Modelo | Esfuerzo |
|---|---|---|
| `Explore` (sustituye al integrado, que hereda el modelo principal) | Haiku | bajo |
| `code-reviewer` | Sonnet | alto |
| `test-runner` | Sonnet | bajo |

Las reglas de delegación y ahorro de tokens están en `claude/rules/orchestration.md`. Elegir un modelo con Enter en `/model` (o `/effort`) escribe en `claude/settings.json`; con `s` en el selector el cambio vale solo para la sesión. Para volver, elige `opusplan` en `/model`.

### Comandos de Claude Code

`/commit` y `/playwright-headed` son comandos sin skill equivalente, por lo que tienen un par nativo en `claude/commands/` además del de `opencode/commands/`. Los dos pares pueden divergir: `align-dotfiles-harnesses` detecta la divergencia y propone la conversión (con confirmación por elemento), pero no es automática ni se ejecuta sola. Para un comando nuevo con lógica propia, ejecuta `/align-dotfiles-harnesses apply`. Diferencias del par de Claude: `argument-hint`, `allowed-tools` y `disable-model-invocation` (solo `/commit`), sin `agent: build`, y sin las inyecciones de `log` y `upstream` (se consultan bajo demanda). El resto de comandos de OpenCode son envoltorios de skills que Claude ya expone con `/nombre`.

Cuando se migra una instalación anterior, el script sustituye el antiguo enlace del directorio completo de skills de OpenCode por enlaces individuales. Los enlaces usan rutas relativas **calculadas desde la ubicación de este clon**; si luego mueves el clon, vuelve a instalar desde la nueva ubicación. Cuando un `git pull` solo cambia archivos dentro de directorios enlazados, no hace falta reinstalar. Cuando cambia un mapeo o se rompe un enlace, vuelve a usar `-DryRun` e instala.

## Dos operaciones diferentes

- **`install.ps1` / `/link-dotfiles`**: enlaza las rutas locales de los tres arneses al clon. En OpenCode: `/link-dotfiles dry`, `/link-dotfiles sync`, `/link-dotfiles doctor` o `/link-dotfiles uninstall`; Codex usa la skill `$link-dotfiles` y Claude Code `/link-dotfiles`. Las acciones de sustitución solicitadas al agente requieren confirmación humana.
- **`align-dotfiles-harnesses`**: compara y alinea **archivos dentro del clon**, sin tocar enlaces. Por defecto solo informa; `apply` pide dirección y confirmación por elemento. Skills: OpenCode ↔ Codex; Claude comparte la versión compatible de OpenCode. Agentes: OpenCode `.md` ↔ Codex `.toml` ↔ Claude `.md`, con adaptación al formato nativo y revisión de campos sin equivalencia. Comandos: OpenCode ↔ Claude (`opencode/commands/` ↔ `claude/commands/`); los envoltorios de skill no generan par y Codex no tiene equivalente. Solo existe un `AGENTS.md` en la raíz, por lo que no se sincroniza por pares.

OpenCode: `/align-dotfiles-harnesses dry-run` o `/align-dotfiles-harnesses apply`. Codex: invoca `$align-dotfiles-harnesses` e indica `dry-run` o `apply`. Claude Code: `/align-dotfiles-harnesses` e indica el modo. La sincronización local del clon no crea commits ni publica cambios en el remoto.

## Migrate Harness Artifacts

Migra y sincroniza skills, comandos, agentes, instrucciones y configuración entre OpenCode, Claude Code y Codex **dentro del proyecto desde el que se invoca**. La skill es global; sus efectos son solo locales a ese repositorio: nunca escribe en las rutas globales de los arneses. Detecta los artefactos del proyecto, permite elegir origen y destino, clasifica cada equivalencia (directa | parcial | alternativa funcional | no soportada) y ejecuta un plan con estados (CREATE | UPDATE | UNCHANGED | ADAPT | UNSUPPORTED | CONFLICT) tras confirmación. Los artefactos generados llevan un bloque de provenance en su frontmatter que hace la operación idempotente y trazable en ciclos sucesivos (OpenCode → Claude Code → Codex → OpenCode). No crea backups: el git del proyecto es la red de seguridad.

Invócala con `/migrate-harness-artifacts` en OpenCode y Claude Code, o `$migrate-harness-artifacts` en Codex. Para alinear artefactos **dentro de este clon** sigue correspondiendo `align-dotfiles-harnesses`: cada skill cubre un ámbito distinto.

## Prompt Augmenter

Invoca `$prompt-augmenter` en Codex, `/prompt-augmenter` en OpenCode o `/prompt-augmenter` en Claude Code. La skill obtiene primero el prompt base y propone hasta tres criterios pertinentes en una sola pregunta: **Aplicar sugeridos / Ver catálogo / Seguir sin criterios**. Si ningún criterio aporta algo al pedido, ejecuta la solicitud sin abrir el selector.

Por ejemplo, para «Corrige el cálculo de envío en el servicio compartido sin cambiar la pantalla del carrito», puede sugerir «Ver dónde se usa» para localizar otros lugares que usan ese cálculo y omitir los criterios de UI. La pregunta y las opciones usan solo etiquetas en español; los identificadores internos quedan ocultos. Si ya sabes qué criterios quieres, indica sus etiquetas junto con la solicitud para saltar el selector, o pide ver el catálogo. La skill lee **solo las referencias elegidas**, informa qué aplicará y ejecuta la solicitud respetando su alcance.

Para añadir un augmenter, crea `references/<nombre>.md` dentro de `prompt-augmenter` y una entrada en `SKILL.md`; copia el cambio a Codex para que ambas versiones queden idénticas. OpenCode y Claude Code ya comparten una sola fuente.

Las skills `git-push-cloud` y `kill-session-processes` también tienen entradas directas para Codex (`$git-push-cloud`, `$kill-session-processes`) y Claude Code (`/git-push-cloud`, `/kill-session-processes`). En OpenCode siguen disponibles mediante `/push-cloud` y `/kill-servers`. Publicar commits o terminar procesos exige las confirmaciones descritas en cada skill; ninguna de esas acciones ocurre durante la sincronización o instalación.

## Mod GitFlow

`claude/mods/gitflow/` es un mod de Claude Code (hooks module TSX) que añade un asistente Git a la terminal. `install.ps1` enlaza cada mod en `~/.claude/mods/<mod>` y `claude/settings.json` los carga con `CLAUDE_CODE_PLUGIN_DIRS` (rutas separadas por `;`, formato de Windows; en Linux/macOS el separador es `:`). Para añadir un mod: crea su carpeta, añade su ruta a esa variable y vuelve a ejecutar el script. Tras instalar, **abre una sesión nueva**; los cambios del repo se recogen con `/reload-plugins`. Si venías del esquema de marketplace, el script retira `dotfiles-mods` y sus instalaciones.

- **Compacto**: una fila sobre el prompt con rama, `+añadidos ~modificados -eliminados`, `↓entrantes ↑salientes`, estado (`● watching`, `◌ fetching`, `⚠ offline`, `✖ conflict`) y `[ ⤢ ]` para expandir.
- **Expandido** (`/gitflow` o `[ ⤢ ]`): repositorio, working tree, sincronización remota, commit sugerido (`Regenerate`, `Edit`, `View diff →` con selección por archivo) y acciones `↓ Pull · Commit · ↑ Push · Commit & Push`, con la recomendada resaltada y las no seguras atenuadas (sin botón) con su motivo.
- **Teclas** (con el panel enfocado): `p` pull · `c` commit · `u` push · `a` commit & push · `x` discard · `z` undo · `r` regenerate · `e` edit · `d` diff · `f` fetch · `g` compactar · `y`/`n` confirmar/cancelar. Los clics funcionan en el layout fullscreen (`"tui": "fullscreen"`).

Seguridad: toda operación que modifica el repo exige un clic de confirmación (dos si el repo tiene hooks, porque el motor ejecuta git **con los hooks desactivados**, o si incluye archivos sensibles); se revalida el estado justo antes de ejecutar. Pull solo con `--ff-only`; push con refspec explícito; nunca `--force`, `reset --hard`, `clean` ni `checkout --`. Divergencias y conflictos se señalan pero no se resuelven solos. **Discard** (`x`, o `↺` por archivo en la vista de diff) equivale a `git restore` sobre los archivos seleccionados, pero reversible: `git stash push -m «gitflow: backup before discard …» -- <rutas>` guarda esas rutas en el stash y las devuelve a `HEAD` en un solo paso, y `[ Undo ]` (`z`) las reaplica con `git stash apply` (lo que estaba en el index vuelve sin stage). Los archivos nuevos (no rastreados o añadidos al index) nunca se tocan. Pide tres pasos de confirmación y no se ofrece con conflictos u operaciones en curso. Las copias no se borran solas: revísalas con `git stash list`; si las eliminas, ese descarte ya no se puede deshacer. Los archivos sensibles (`.env*`, `*.pem`, `id_rsa`, `credentials*.json`, …) quedan fuera de la selección y del prompt de IA. `git fetch` corre cada 120 s sin prompts de credenciales, con backoff ante desconexión.

IA: Haiku solo al abrir el panel sin sugerencia válida o al pulsar `Regenerate`, con caché por hash del diff (en `$.store`) y diff recortado y redactado; si está desactivada o falla, se usa una heurística local sin tokens. Opciones (`/config` → gitflow): `fetchIntervalSec`, `commitLanguage` (`es`/`en`), `palette` (`auto` sigue el `theme` de Claude Code; `dark`/`light` lo fuerzan), `ai` (`on`/`off`). En sesiones sin interfaz (`claude -p`, SDK) el mod no monitorea ni hace fetch.

Pruebas: `claude plugin test claude/mods/gitflow` (unitarias y de UI con un git simulado) y, con `bun` instalado, `bun claude/mods/gitflow/sandbox/real-git.ts` (escenarios con git real en un directorio temporal aislado: dos dispositivos, cambios simultáneos, divergencia, conflicto, desconexión, lock, rama sin upstream, HEAD desacoplado y hooks). Comprobación estática: `claude plugin validate claude/mods/gitflow`.

Checklist manual tras instalar: la banda aparece en un repo Git y no en otra carpeta · editar un archivo actualiza los contadores en ~3 s · un push desde otro equipo muestra `↓1` y un aviso discreto tras el siguiente fetch · Pull/Push piden confirmación y Cancel no cambia nada · el panel se adapta al estrechar la terminal.

## Mod Dev Server Manager

`claude/mods/dev-server-manager/` es un mod de Claude Code que administra los servidores de desarrollo del proyecto (frontend y backend) desde un panel. Detectar, iniciar, detener, reiniciar, consultar el estado y ver logs es **código determinista: no consume tokens**. Se abre con `/devservers` o con `[ ⤢ ]` en la fila compacta sobre el prompt (`◆ DevSrv ● web :4200 ◌ api :8080`).

- **Detección**: Angular, React/Vue/Svelte (Vite, CRA, Vue CLI), Next.js, Nuxt, Astro, Remix, NestJS, Express/Fastify/Koa/Hono, Spring Boot y Quarkus (Maven/Gradle, con `mvnw`/`gradlew` si existen), Django, FastAPI y Flask (respeta `.venv`). Recorre la raíz y dos niveles de subcarpetas, prioriza los scripts del propio proyecto (`dev`, `start`, `serve`, `start:dev`) y el gestor por lockfile (`pnpm`, `yarn`, `bun`, `npm`). El puerto sale del script, `angular.json`, `vite.config.*`, `.env` o `application.properties/yml`, y si no, del valor habitual del framework. Nunca se inventan servicios: un proyecto solo con frontend muestra solo el frontend.
- **Banda**: igual que GitFlow, aparece sola sobre el prompt; en un proyecto sin configurar anuncia `N servers detected · press d to set up` (la detección solo lee manifiestos) y no aparece si no hay nada detectable.
- **Primera vez**: una pantalla de revisión muestra cada servicio con su comando (editable, con scripts alternativos) y el cuerpo del script; **nada se ejecuta hasta confirmar y pulsar Start**. La configuración validada se guarda por proyecto en el `$.store` del mod (fuera del repo, indexada por la ruta real) y no se repite el análisis. Si cambian los scripts o dependencias de un manifiesto vigilado aparece `⚠ … changed · Re-detect`.
- **Estado real**: `● RUNNING` exige proceso vivo con la identidad que lanzó el mod **y** un puerto TCP en escucha dentro de su árbol de procesos; hasta entonces es `◌ STARTING`. Una caída o un arranque sin puerto en 60 s (120 s en JVM) es `✖ ERROR` con la última línea de error del log. Si el servidor escucha en otro puerto que el esperado se muestra el real.
- **Acciones por estado**: cualquier estado → `≡ Logs` y `✎ Edit` (nombre visible, comando y puerto del proyecto); detenido o con error → además `▶ Start`; en marcha → además `■ Stop`, `↻ Restart` y `↗ Open`. El nombre editado es el que muestra la banda (recortado a 14 columnas) y sobrevive a `Re-detect`. Globales: `Start All` (backends primero) y `Stop All`.
- **Puertos y procesos ajenos**: antes de iniciar se comprueba el puerto esperado; si lo ocupa otro proceso se muestra quién (nombre y PID) y se elige `Start anyway` o `Cancel`. **Nunca** se detiene un proceso que no lanzó el mod ni se cambia un puerto. Antes de cada Stop/Restart se verifica PID + hora de creación + marcador en su línea de comandos, y se mata el árbol completo (`taskkill /T /F` en Windows; grupo de procesos con TERM y luego KILL en Linux/macOS).
- **Logs**: visor por servicio con la cola del archivo (64 KiB y 400 líneas como máximo), errores en rojo y avisos en ámbar, `⏸ Pause`/`▶ Follow` y `Issues only`.
- **Persistencia**: los servidores se lanzan desacoplados de Claude Code (en Windows mediante WMI; en POSIX con `set -m` y `nohup`), con la salida en un archivo bajo `CLAUDE_PLUGIN_DATA`. Sobreviven a recargar el mod y, con `onExit: keep` (por defecto), a cerrar Claude Code: la siguiente sesión los reconoce por su identidad. Con `onExit: stop` se intentan detener al cerrar la sesión (best effort: el motor da 1,5 s).
- **Haiku**: solo si una carpeta tiene manifiestos y las reglas no deducen el comando, aparece `✦ Ask Haiku` en la revisión. Envía extractos recortados y redactados de los manifiestos con `model: 'haiku'`, acepta solo comandos simples de ejecutores conocidos y siempre pide confirmación. No cambia el modelo de la sesión; si Haiku no está disponible informa y **no** recurre a otro modelo. `ai: off` lo desactiva.

Instalación: se instala con el resto de mods (ver GitFlow). Tras instalar, abre una sesión nueva y comprueba `claude plugin list` (`dev-server-manager@inline … loaded`).

Opciones (`/config` → dev-server-manager): `onExit` (`keep`/`stop`), `ai` (`on`/`off`), `palette` (`auto`/`dark`/`light`).

Limitaciones conocidas: en Windows el servidor hereda el entorno del registro (PATH de usuario y de sistema), no el de la terminal donde abriste Claude Code; no instala dependencias (solo avisa si falta `node_modules`); los logs de un servidor en marcha crecen hasta el siguiente Start (se truncan entonces); un daemon que el servidor deja fuera de su árbol (p. ej. el daemon de Gradle) no se detiene.

Pruebas: `claude plugin test claude/mods/dev-server-manager` (detección con un sistema de archivos simulado, máquina de estados, scripts y logs), `bun claude/mods/dev-server-manager/sandbox/real-servers.ts` (procesos reales: lanzamiento desacoplado, Running con puerto real, conflicto, negativa a matar un proceso ajeno, Stop sin huérfanos) y la comprobación estática `claude plugin validate claude/mods/dev-server-manager`.

Checklist manual tras instalar: `/devservers` en un proyecto con frontend y backend propone ambos · nada corre antes de `Confirm` y `Start` · tras `Start All` los estados pasan de `◌ STARTING` a `● RUNNING` solo cuando el puerto responde · ocupar el puerto a mano y pulsar Start muestra el conflicto sin matar nada · `Stop` libera el puerto y no deja `node`/`java` huérfanos · recargar el mod (`/reload-plugins`) y cerrar y reabrir Claude Code mantiene los servidores y los reconoce · un segundo proyecto no ve los servicios del primero.

## App Dotfiles Manager

`tools/dotfiles-manager/` contiene una app de escritorio de Claude que reúne en una ventana lo que hacen `install.ps1`, `sync-agents` y git:

- **Inicio**: estado de los tres tramos (GitHub → clon → este equipo) y lista de lo que requiere atención.
- **Skills, Comandos, Agentes, Configuración**: cada elemento frente a OpenCode, Codex y Claude Code, con diff lado a lado y botones para sincronizar en la dirección elegida, crear, editar y crear lo que falta.
- **Enlaces**: `install.ps1 -Doctor`, enlazar o quitar enlaces (siempre tras ver el `-DryRun`) y adoptar al repo las skills que aparecen en un equipo fuera de él.
- **MCP**: servidores de OpenCode, Codex y Claude Code en sus archivos del repo (`opencode/opencode.jsonc`, `codex/config.toml`, `claude/claude.json`): ver diferencias, añadir, editar, eliminar, activar, copiar entre harness y adoptar los de este equipo. Admite valores directos para claves: quedan en claro en el repo, así que mantenlo privado. Los MCP de plugins y de claude.ai no se gestionan.
- **PowerShell** (solo Windows): dependencias (`oh-my-posh` y módulos), fuentes de `powershell/fonts/`, estado del perfil y del tema, y el fragmento de Windows Terminal (se copia para fusionarlo a mano; la app no lo modifica).
- **Git**: comprobar GitHub, traer cambios, crear commits y publicarlos.
- **Equipo nuevo**: asistente que clona el repo, comprueba `git`, `pwsh`, `winget` y el Modo Desarrollador, instala dependencias y fuentes (Windows) y enlaza.

Toda escritura muestra antes un plan con sus diffs; lo reemplazado va a la papelera y cada paso queda en Actividad. Se instala desde el artefacto en Claude Desktop con «Instalar como app» y necesita el permiso de acceso completo. La fuente y su especificación (`SPEC.md`) están en `tools/dotfiles-manager/`; las pruebas de la lógica se ejecutan con `node --test` dentro de `tools/dotfiles-manager/`. Servida en `localhost` sin Claude, la app abre un modo demo con datos simulados.

## Límites

- El instalador no ejecuta `align-dotfiles-harnesses`, builds ni pruebas.
- Claude Code **CLI local** carga `~/.claude/skills/`; las sesiones cloud de Claude no cargan las skills personales de esa carpeta.
- Los agentes con campos o capacidades sin equivalente entre arneses requieren una decisión explícita; `align-dotfiles-harnesses` no inventa equivalencias de permisos o modelos.
- Los symlinks requieren Modo Desarrollador en Windows o permisos para crearlos. En Linux, `install.ps1` necesita PowerShell 7 (`pwsh`) y enlaza herdr en `~/.config/herdr` (o `$XDG_CONFIG_HOME/herdr`); el hook de herdr en `claude/settings.json` invoca `powershell` y solo funciona en Windows. OpenCode y Codex pueden necesitar reiniciar la sesión para descubrir cambios de configuración; Claude Code permite `/reload-skills` si el directorio de skills se creó después de iniciar la sesión.

Sin licencia definida.
