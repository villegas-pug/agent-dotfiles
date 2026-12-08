# Dotfiles Manager: especificación (v2)

Dotfiles Manager es una app de escritorio de Claude: un artefacto con la capability `desktop` y el permiso `full-access`. Mantiene sincronizados skills, agentes, comandos y configuración de `agent-dotfiles` para OpenCode, Codex y Claude Code en cualquier equipo con Windows o Linux. Esta especificación manda sobre el código.

## Los tres tramos de la sincronización

```
GitHub  ⇄  Clon local  ⇄  Harness de este equipo
 git        paridad OC/CX/CC     install.ps1 (symlinks)
```

| Tramo | Lectura | Escritura (siempre con plan confirmado) |
|---|---|---|
| GitHub ⇄ Clon | `git fetch --prune` al abrir; commits entrantes y salientes; cambios locales | `pull --ff-only`, `add` + `commit -F -`, `push` |
| Clon (paridad) | hash por archivo de skills; cuerpo de comandos; descripción de agentes | copiar o convertir en la dirección elegida, crear, editar |
| Clon ⇄ Equipo | `install.ps1 -Doctor`; skills fuera del repo | `install.ps1`, `-Uninstall`, adoptar al repo |

## Fuentes de verdad

- **Contenido**: el clon.
- **Enlaces**: `install.ps1`. La app no reimplementa el mapeo: parsea su salida y la de `-DryRun`.
- **Reglas de equivalencia**: `opencode/skills/sync-agents/SKILL.md`. Si difieren de esta spec, gana la skill.
- **Configuración de la app**: `tools/dotfiles-manager/dotfiles-manager.json`, con las divergencias intencionales y el remoto por defecto.

## Modelo de equivalencia

- **Skills**:
  - Se comparan `opencode/skills/<n>/` y `codex/skills/<n>/` archivo a archivo, con SHA-256 y normalización a LF.
  - Se ignoran los directorios que empiezan por `.`, `node_modules`, `__pycache__`, `.skill-lock.json` y `agents/openai.yaml`.
  - Claude Code recibe la copia de OpenCode mediante un enlace en `~/.claude/skills/<n>`.
- **Comandos**:
  - Se emparejan por nombre (`opencode/commands` y `claude/commands`) y se compara solo el cuerpo.
  - Un comando de OpenCode sin par que cita una skill existente es un **envoltorio**: no necesita par.
  - Codex no admite comandos.
- **Agentes**:
  - Se emparejan por nombre (`.md` en OpenCode y Claude Code, `.toml` en Codex).
  - Se comparan la descripción y las instrucciones normalizadas.

## Conversiones (`js/convert.js`)

| Dirección | Transformación | Pérdidas que se informan |
|---|---|---|
| Comando OC → CC | quita `agent`, `model`, `subtask`; añade `argument-hint` si hay `$ARGUMENTS`; deriva `allowed-tools` de `` !`cmd` ``; `disable-model-invocation` opcional | claves de OpenCode; inyecciones con tuberías |
| Comando CC → OC | quita `argument-hint`, `allowed-tools`, `disable-model-invocation` | esas claves |
| Agente → `.toml` | `name`, `description`, `developer_instructions` (string multilínea) | campos de permisos o herramientas (**críticas**: exigen marcar una casilla) |
| Agente → `.md` | `description` (más `name` en Claude Code) y cuerpo | igual |

En todas las conversiones (comandos y agentes, `.md` y `.toml`) se conservan las claves propias del destino que ya existían (`model`, `tools`, `color`, `sandbox_mode`, tablas `[mcp_servers.*]`…) y el plan lo indica en sus notas.

Las descripciones YAML en bloque (`>`, `>-`, `|`) se leen completas.

### Validación y compatibilidad

- `validateOutput` comprueba lo generado (frontmatter cerrado, `description`/`name` obligatorios, TOML con `name`, `description` y `developer_instructions`). Si falla, el plan queda **bloqueado**: la hoja muestra los errores y no permite aplicar.
- `checkSkillCompat` avisa cuando una skill con claves o sintaxis de Claude (`allowed-tools`, `$ARGUMENTS`, `` !`cmd` ``…) se lleva a Codex, que solo admite `name` y `description`.

### Adaptación opcional con Claude (`js/ai.js`, `js/ui/adapt.js`)

- Usa la capacidad `sample` del artefacto. Si el entorno no la ofrece, el botón no aparece.
- Solo se muestra en la hoja de confirmación cuando el plan tiene pérdidas, avisos o errores, y solo actúa si el usuario pulsa «Adaptar con Claude».
- Se envía a Claude el archivo de origen y, si existe, el destino actual, junto con las reglas de formato del destino. La plataforma pide consentimiento en la primera llamada y consume el uso de Claude del usuario.
- La respuesta pasa por `validateOutput`. Si trae `tools`, `permission` o `sandbox_mode`, el plan se marca como crítico y exige la casilla de confirmación.
- El usuario elige **modelo** (Automático, Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.2) y **esfuerzo** (predeterminado, bajo, medio, alto). Se pasan a `sample` como `model`, `modelTier` (respaldo) y `effort`; la app muestra qué modelo respondió y avisa si la plataforma usó otro nivel. La elección se recuerda solo mientras la app está abierta.
- El resultado sustituye al texto del plan y se revisa en el diff; «Volver a la conversión base» lo deshace antes de aplicar.

### Ayuda de Claude ante bloqueos (`js/rescue.js`, `js/ui/rescue.js`)

- Aparece como «Pedir ayuda a Claude» cuando la app se bloquea: clon divergido de GitHub (`ahead` y `behind` > 0), clon fuera de `main` o en HEAD desacoplado, git no disponible, fallo de `install.ps1` y cualquier plan que falle al aplicarse.
- La app toma antes una instantánea de **solo lectura** (`collectSnapshot`: estado, commits de cada lado, cherry, reflog y nombres de archivos modificados, nunca su contenido) y la envía con el error. El panel lo avisa antes de la primera llamada. Mismo selector de modelo y esfuerzo que «Adaptar con Claude».
- Claude devuelve `{diagnosis, steps, notes}`. **No ejecuta nada**: cada paso pasa por `checkStep`, una lista cerrada (pull `--ff-only`/`--rebase`, rebase `origin/main`, merge `--ff-only`, stash, `switch main`, `reset --hard origin/main`, push a main, `install.ps1`, y en Windows `winget install Microsoft.PowerShell` con argumentos fijos). El riesgo lo calcula el código; lo no permitido se muestra como «descartado». Máximo 6 pasos.
- Para corregir un fallo del propio script, Claude puede proponer `edit-file`: reemplazo puntual (máx. 4000 caracteres) en un archivo de la lista `EDITABLE_FILES` (hoy solo `install.ps1`). La app comprueba que el fragmento aparezca exactamente una vez en el texto leído, lo aplica como un `replace` (el original va a la papelera) y el plan queda **crítico**: exige revisar el diff («Ver cambio») y marcar la casilla. El contenido de `install.ps1` solo se envía a Claude cuando el fallo es de enlazado o lo menciona.
- `remove-link`: quita un enlace simbólico o unión roto (p. ej. con destino en un volumen desconectado) sin seguirlo. Solo acepta rutas dentro del home y de `LINK_ROOTS` (`~/.claude`, `~/.codex`, `~/.config/opencode`, herdr), sin `..`. `host.removeLink` solo usa `rm`/`del` sobre enlaces; sobre lo que no lo parece (p. ej. un punto de montaje de volumen roto, que Node ve como carpeta) usa únicamente `rmdir` no recursivo, que quita el punto de montaje o una carpeta vacía y nunca borra contenido. Para que Claude vea el estado real, la app hace un sondeo de solo lectura (`probePaths`: atributos, tipo de enlace y destino) de las rutas que cita el error y de su carpeta, y lo envía en `<sondeo>`. Claude lo propone antes del paso `install`.
- **Descartar cambios locales** (vista Git): botón «Descartar» por archivo y para los seleccionados. Plan crítico con casilla. Lo nuevo o añadido va a la papelera (recuperable); lo modificado, borrado o renombrado vuelve a `HEAD` con `checkout HEAD` (`--literal-pathspecs`) y **no es recuperable**; los archivos en conflicto se omiten. Nunca usa `clean` ni `reset --hard`.
- **install.ps1 fuera del proceso de la app** (`host.execOutside`, Windows): la auditoría, la simulación y la instalación se ejecutan en un proceso creado por el servicio WMI (`Win32_Process.Create`), no descendiente de la app, y su salida vuelve por archivos en `C:/Users/Public`. Así, si Windows virtualiza AppData para los procesos de la app, herdr se audita y se enlaza igual que desde una terminal normal. Si no se puede crear ese proceso, se ejecuta dentro de la app como antes.
- **Destinos que la app no puede tocar** (`AppData`): en algunos equipos Windows impide a la app modificar `AppData\Roaming` (error de «punto de montaje»). La hoja de error ofrece «Omitir <destino> y seguir enlazando», donde el destino se deduce de la ruta que cita el error cruzada con la auditoría (`appDataSourcesIn`; herdr, el tema de oh-my-posh…; si el error no cita un destino conocido, no hay botón): la app guarda la preferencia (`dfm.skipLinks`) y pasa `-Skip <origen>` a `install.ps1` (auditoría, simulación e instalación), de modo que no cuenta como pendiente ni bloquea el resto. Ese destino se enlaza desde una terminal normal; en Enlaces hay un aviso y un botón para volver a gestionarlo desde la app.
- **Solo consulta, nunca `pull` automático**: al abrir la app lee el clon (escaneo, auditoría y estado de git) y consulta GitHub con `git fetch --prune`, que no modifica el clon. Al volver a la ventana solo lee el clon. `git fetch` también se ejecuta con «Actualizar», «Comprobar GitHub» o tras publicar, resolver conflictos o aplicar pasos. Traer cambios es siempre manual (botón «Traer», con confirmación).
- Los errores de PowerShell se muestran sin secuencias de color ANSI (`stripAnsi` en `host.exec`).
- Los pasos válidos abren la hoja de confirmación habitual (`runPlan`). `reset --hard` marca el plan como crítico: exige la casilla y la app lista los commits y archivos que se perderían (calculado por la app, no por Claude).
- Los comandos de git se ejecutan con `spawn` sin shell y `core.editor=true`, para que un rebase no abra un editor.
- **Resolver conflictos** (`conflicts.js`, `ui/conflicts.js`): si hay un rebase o merge detenido por archivos en conflicto, la app lo detecta (`readConflicts`, solo lectura), muestra las dos versiones de cada archivo de texto y deja elegir «La de GitHub» o «La tuya». Aplica la elección con `git checkout --ours|--theirs`, `git add` y `git rebase|merge --continue` (en un rebase «ours» es GitHub; en un merge, al revés), tras la confirmación habitual. También ofrece cancelar la operación (`--abort`). No mezcla ni edita texto; conflictos sin versión de texto (borrado en un lado) se dejan a mano. Si hay archivos sin resolver pero ninguna operación en curso (p. ej. tras un `stash pop`), la hoja ofrece «la confirmada en el clon» o «la de tus cambios pendientes» y solo los marca como resueltos. «Traer» abre esta hoja antes de intentar el pull. «Pedir ayuda a Claude» abre esta hoja primero si hay conflictos, porque Claude no puede editar archivos.
- Mientras Claude analiza o la hoja aplica pasos, la hoja queda **bloqueada** (`setSheetBusy`): barra de progreso, aviso con spinner, cabecera y pie inertes, y Escape, el velo y la «×» no la cierran. Solo se libera al terminar, al fallar o con «Cancelar» durante el análisis.

## Dependencias de PowerShell y fuentes (`js/deps.js`, `js/fonts.js`)

Solo Windows. El menú **PowerShell** (`js/ui/powershell.js`; oculto fuera de Windows, con insignia de pendientes) y un paso del asistente de equipo nuevo (antes de los enlaces) auditan e instalan lo que el perfil de PowerShell necesita. Instalar siempre muestra antes la lista de lo pendiente y pide confirmación; «Configurar todo» encadena dependencias, fuentes y enlaces con una confirmación por etapa (cancelar una detiene la cadena).

- **Dependencias**: `oh-my-posh` (fijo en `deps.js`, se instala con winget) y los módulos de `powershell/modules.json`. `parseModules` solo admite nombres `^[A-Za-z0-9._-]+$` y versiones `^\d+(\.\d+){1,3}$` (lo demás se descarta con aviso), porque acaban en un comando. Estado por elemento: `ok`, `missing` o `version-mismatch`; un único proceso de pwsh (`Get-Module -ListAvailable` y `oh-my-posh --version`). Instalar: `winget install JanDeDobbeleer.OhMyPosh -s winget` (con `--accept-source-agreements --accept-package-agreements`, porque no hay consola interactiva) e `Install-Module <name> -RequiredVersion <v> -Scope CurrentUser -Force`. Si winget o PSGallery fallan (p. ej. `0x80072eff`, TLS bloqueado), `explainDepsError` añade la alternativa manual (descargar el `.msix` desde el navegador).
- **Fuentes**: se leen de `powershell/fonts/` (recursivo; `.ttf`, `.otf`, `.ttc`). Sin carpeta o vacía muestra «Sin fuentes en el repo» y no es un error. Se instalan **todas** las que falten o estén desactualizadas, **por usuario y sin administrador**: copia plana a `%LOCALAPPDATA%\Microsoft\Windows\Fonts` y valor en `HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Fonts` con la ruta completa, nombrado `<Familia> - <archivo> (TrueType|OpenType)` (el nombre de archivo evita que regular y negrita de una familia se pisen). Es idempotente: compara el nombre registrado y el hash SHA-256 (`installed`, `missing`, `outdated`). Dos archivos con el mismo nombre en subcarpetas distintas se rechazan.
- **Ejecución**: un único script de pwsh (constante `FONTS_SCRIPT`) que recibe `-Mode check|install` y `-Source` por argumentos (ninguna ruta se interpola en el texto). Se escribe en `C:/Users/Public/dfm-fonts-*.ps1`, se ejecuta con `execOutside` (AppData y el registro pueden estar virtualizados para la app) y se elimina solo. En la hoja de confirmación se puede ver su contenido con «Ver cambio». Para ello `ops.js` acepta `op.outside` (además de `install.ps1`).
- **Límites**: no se desinstala ninguna fuente, no se instalan para todos los usuarios (requiere administrador), no se descargan de internet y no se toca el perfil de PowerShell. Las apps abiertas deben reiniciarse para ver las fuentes nuevas.
- **Menú PowerShell**: cuatro paneles. *Dependencias* y *Fuentes* (lista completa con estado por elemento y botón de instalar propio), *Perfil y tema* (filas de la auditoría con origen bajo `powershell/`; «Enlazar» ejecuta `install.ps1` completo tras su simulación y avisa de que el perfil se reemplaza sin respaldo) y *Windows Terminal* (muestra `powershell/windows-terminal.fragment.json`, lo copia al portapapeles y comprueba que las fuentes que usa estén en `powershell/fonts/`; nunca escribe en el `settings.json` de Windows Terminal). «Configurar todo» encadena dependencias, fuentes y enlaces.
- **Carga**: tras el primer `refresh` el estado se lee en segundo plano; después solo al abrir PowerShell o tras instalar (cuesta uno o dos procesos de pwsh, el de fuentes vía WMI).

## Menús por área: barra lateral y MCP (`js/cfg.js`, `js/mcp.js`, `js/ui/mcp.js`)

La barra lateral se agrupa en secciones (*Contenido*, *Integraciones*, *Sistema*). Cada menú nuevo lee y escribe el **archivo nativo del repo** de cada harness (sin manifiestos propios); `install.ps1` ya los enlaza al equipo. Toda escritura es un plan con «Ver cambio» y confirmación. Los menús previstos son MCP, Plugins, Mods, Hooks y permisos, Herdr, Instrucciones y Apariencia; este apartado recoge los que ya existen (Herdr, Instrucciones y Apariencia siguen pendientes). A diferencia de MCP, Plugins y Hooks **no son portables entre harness** (formatos distintos), así que se gestionan por harness, sin «copiar» ni «igualar».

### MCP

- **Fuentes**: `opencode/opencode.jsonc` (`mcp`), `codex/config.toml` (`[mcp_servers.*]`) y `claude/claude.json` (`mcpServers` de nivel usuario). Los MCP de proyecto, de plugins y de claude.ai los gestiona cada app y no se tocan.
- **Modelo neutro** `{ name, type: stdio|http, command, args, env, url, headers, enabled, extra }`. Se empareja por nombre; el estado por harness es `igual`, `distinto` o `falta` respecto del primero que lo tiene. Las variables se normalizan a `${VAR}` (OpenCode usa `{env:VAR}`). `extra` conserva lo propio del harness de origen (p. ej. `startup_timeout_sec` de Codex) y se descarta con aviso al copiar a otro.
- **Escritura quirúrgica** (`js/cfg.js`): OpenCode reemplaza solo el objeto `mcp` (respeta comentarios y cadenas; los comentarios *dentro* del bloque se pierden y el plan lo avisa); Codex sustituye las tablas `[mcp_servers.<n>]`, `.env` y `.http_headers`; Claude reescribe el JSON conservando el resto de claves. Cada resultado se vuelve a leer: si no sale igual, el plan queda bloqueado y no se escribe nada.
- **Acciones**: añadir, editar, eliminar, activar/desactivar (no aplica a Claude Code, que no puede desactivar a nivel de usuario), copiar o igualar entre harness y adoptar al repo los MCP de este equipo (`~/.config/opencode/opencode.jsonc`, `~/.codex/config.toml`, `~/.claude.json`). Solo las filas con versiones distintas cuentan para la insignia del menú.
- **Secretos**: se admiten valores directos (el repo es un vault privado). Se enmascaran en pantalla con «Mostrar valores», y el plan avisa de lo que se guardará en claro. «Ver cambio» muestra el archivo tal cual. Nunca se envían a la IA.
- **Avisos por destino**: Codex no expande `${…}`; en Windows Claude Code necesita `cmd /c npx` para los MCP locales con `npx`.

### Plugins (`js/plugins.js`, `js/ui/plugins.js`)

- **Fuentes**: Claude Code, `claude/settings.json` (`enabledPlugins` y `extraKnownMarketplaces`); Codex, tablas `[plugins."id@mercado"]` de `codex/config.toml` (campo `enabled`); OpenCode, el array `plugin` de `opencode/opencode.jsonc`.
- **Acciones**: añadir, activar/desactivar y eliminar por harness; en Claude Code, añadir y quitar mercados `github`. Validación: `id@mercado` con `^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$` y, en OpenCode, un paquete npm (`@ámbito/nombre@versión`).
- **Críticos** (casilla de confirmación): guardar un plugin activo o un mercado nuevo, porque traen código que se ejecuta en cada sesión. Quitar o desactivar no lo es.
- **Límites**: la app no instala nada; Claude Code instala el plugin al abrirse. Las entradas «bundled» o `primary-runtime` de Codex las escribe su propia app: se muestran como gestionadas por Codex. Se reescribe solo el miembro o las tablas afectadas; el resultado se relee y, si no coincide, el plan queda bloqueado.
- **En este equipo**: se leen `~/.claude/settings.json`, `~/.codex/config.toml` y `~/.config/opencode/opencode.jsonc` (solo lectura) y se ofrece «Adoptar al repo» para lo que falta o está en otro estado. La insignia del menú cuenta esas diferencias. Mods, hooks y permisos no tienen comparación con el equipo: `install.ps1` enlaza `claude/settings.json` y es el mismo archivo.

### Mods (`js/mods.js`, `js/ui/mods.js`) — solo Claude Code

- **Fuente**: carpetas `claude/mods/<n>/` con `.claude-plugin/plugin.json`. `install.ps1` las **autodescubre** y las enlaza en `~/.claude/mods/<n>` (añadir un mod no requiere editar el script). `claude/settings.json` los carga con `env.CLAUDE_CODE_PLUGIN_DIRS` (separador `;`, rutas `~/.claude/mods/<n>`).
- **Estado por mod**: en el repo, cargado (presente en `CLAUDE_CODE_PLUGIN_DIRS`) y enlazado (auditoría de `install.ps1`). Se muestran nombre, versión, descripción y módulos de `hooks/hooks.json`.
- **Acciones**: activar es un plan **crítico** (carga código al arrancar) y desactivar no; edita solo ese valor de `env` (el resto de claves se conserva) y avisa de que surte efecto al reiniciar Claude Code; un mod nuevo requiere además «Enlazar». Avisa de rutas de `CLAUDE_CODE_PLUGIN_DIRS` sin carpeta en el repo. La app **no crea ni edita el código** de un mod.

### Hooks y permisos (`js/hooks.js`, `js/perms.js`, `js/ui/hooks.js`)

- **Hooks de Claude Code** (`hooks` de `claude/settings.json`): `evento → [{ matcher, hooks: [{ type, command, timeout }] }]`. Los eventos válidos son una lista cerrada (`HOOK_EVENTS`); solo se editan hooks `type: command` y el resto se muestra de solo lectura. Codex solo tiene el interruptor `[features] hooks` y en OpenCode los hooks son plugins: se informa sin editor propio.
- **Seguridad**: un hook ejecuta código en cada sesión. Añadir o cambiar un `command` marca el plan como **crítico** (casilla de confirmación) y el comando se ve íntegro en «Ver cambio». Nunca se envía a la IA. Los comandos específicos de Windows se avisan.
- **Permisos**: Claude Code, `permissions.allow|ask|deny` (reglas de texto, p. ej. `Bash(npm run *)`) y `defaultMode`; OpenCode, `permission` (herramienta → `allow|ask|deny`, con el submapa de `skill`); Codex, solo `approvals_reviewer` y `[windows] sandbox`. Son **críticos**: añadir reglas a `allow`, `defaultMode: bypassPermissions` y, en OpenCode, permitir (`allow`) toda una herramienta o el patrón `*`. `skipDangerousModePermissionPrompt` se muestra con un aviso de riesgo y la app nunca lo cambia. Los escalares de Codex son de solo lectura: los valores admitidos los define Codex. Un cambio de modo o de acción cancelado deja el desplegable en el valor del repo.

## Estados

| Estado | Gravedad |
|---|---|
| `igual`, `enlazado` | ok |
| `divergencia intencional`, `envoltorio de <skill>` | info |
| `distinto`, `falta en X`, enlace `real` u `other-link` | warn |
| enlace `missing` | bad |

La gravedad de una fila es la peor entre contenido y enlace.

## Reglas de seguridad

1. **Planificar → confirmar → aplicar** (`js/ops.js`): ninguna acción escribe sin mostrar antes la hoja con las operaciones y su diff.
2. Lo que se reemplaza o elimina va a la papelera (`shell.trashItem`). Solo se quitan enlaces simbólicos con `unlink`.
3. Los procesos se lanzan con `spawn` y argumentos separados, sin shell. El mensaje de commit va por stdin.
4. «Crear commit» solo pasa a `git add` las rutas que git puede resolver (`stagePaths`): un borrado o el origen de un renombrado ya preparados no se vuelven a añadir (darían «pathspec did not match»); si no queda ninguna, se omite el `add`. La app solo hace commit o push cuando el usuario pulsa el botón correspondiente tras ver el plan.
5. Cada aplicación queda en el **Registro de actividad** con sus pasos.
6. `full-access` exige que el artefacto sea privado y de la organización.
7. **Solo `main`**: el repositorio se trabaja y se publica únicamente en `main`. La app nunca crea ramas; si el clon está en otra rama o en HEAD desacoplado, avisa y desactiva «Crear commit» y «Publicar». Solo puede volver a `main` con `git switch main` como paso propuesto por la ayuda de Claude y confirmado por la persona. El push es siempre `git push -u origin main` (`js/git.js`: `branchPolicy`, `pushOp`).

## Arquitectura

| Archivo | Responsabilidad |
|---|---|
| `index.html`, `styles.css` | Shell, manifest y tokens de diseño (claro y oscuro) |
| `js/main.js` | Estado, acciones, render y arranque |
| `js/host.js`, `js/host-mock.js` | Adaptador de escritorio y host en memoria para el modo demo |
| `js/scan.js` | Inventario del clon y de lo que está fuera del repo |
| `js/rules.js` | Modelo de equivalencias |
| `js/convert.js`, `js/plans.js` | Conversiones, validación y constructores de planes |
| `js/ai.js`, `js/ui/adapt.js` | Adaptación opcional con Claude (`sample`) |
| `js/rescue.js`, `js/ui/rescue.js`, `js/ui/ai-picker.js` | Ayuda de Claude ante bloqueos: validador de pasos, plan y panel |
| `js/ops.js` | Ejecutor de planes |
| `js/git.js`, `js/links.js` | Git e `install.ps1` |
| `js/cfg.js`, `js/mcp.js`, `js/ui/mcp.js` | Edición quirúrgica de JSONC/TOML y menú MCP |
| `js/plugins.js`, `js/mods.js`, `js/hooks.js`, `js/perms.js` | Lectura y escritura quirúrgica de plugins, mods, hooks y permisos (puros) |
| `js/ui/{plugins,mods,hooks,form}.js` | Menús Plugins, Mods y Hooks y permisos, y el formulario genérico de una hoja |
| `js/plans.js` (`planCfgEdit`) | Plan genérico «reescribir y releer»: `planPlugin`, `planMarketplace`, `planMod`, `planHooks`, `planClPerms`, `planOcPerm` |
| `js/deps.js`, `js/fonts.js`, `js/ui/powershell.js` | Dependencias de PowerShell y fuentes de la máquina (Windows) y su menú |
| `js/diff.js` | Diff de líneas, lado a lado |
| `js/ui/*` | Componentes y vistas |
| `tests/` | `node --test` (desde `tools/dotfiles-manager/`) sobre la lógica pura |

## Modo demo

En `localhost`, sin la API de escritorio, la app usa `host-mock.js`: un clon simulado en memoria que no toca el disco. Sirve para revisar la UI en un navegador.

## Riesgos conocidos

- Parsear el texto de `-Doctor` es frágil; una opción `-Json` en `install.ps1` lo resolvería.
- Los archivos de configuración enlazados (`claude/settings.json` y similares) los reescribe el propio harness y ensucian `git status`.
- `install.ps1` reemplaza rutas reales sin respaldo. La app muestra siempre la simulación antes.
- El hook `powershell … herdr-agent-state.ps1` de `claude/settings.json` es específico de Windows.
- La app se actualiza republicando el artefacto; la fuente vive en este directorio.
