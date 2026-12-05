# Herdr Orchestrator

Configura y supervisa agentes interactivos en la pestaña de Herdr desde la que invocas la skill. Requiere la [skill oficial `herdr`](https://herdr.dev/tui/docs/agent-skill/), Herdr TUI con cliente y servidor compatibles, Python 3.11+ en `PATH` y los CLI de los agentes que quieras usar. Para separar árboles de trabajo también requiere Git. En Windows se admiten ejecutables y shims de PowerShell (`pwsh`); Herdr debe poder resolver el ejecutable canónico dentro del panel.

## Installation

La copia canónica es `opencode/skills/herdr-orchestrator/` en este repositorio. En Windows, el instalador de este repositorio enlaza la skill para OpenCode y Claude Code. Para otros entornos, enlaza o copia **la carpeta completa** a un directorio de skills que lea el host:

| Host | Directorio global habitual | Invocación |
| --- | --- | --- |
| OpenCode V2 | `~/.agents/skills/` o `~/.claude/skills/` | `/herdr-orchestrator` con el comando del repositorio; `@herdr-orchestrator` si solo instalaste la skill |
| Codex CLI | `~/.codex/skills/` con el instalador de este repositorio; `~/.agents/skills/` para instalación independiente | `$herdr-orchestrator` seguido de tu solicitud |
| Claude Code | `~/.claude/skills/` | `/herdr-orchestrator` |
| Kimi Code | `~/.agents/skills/` | `/skill:herdr-orchestrator` |

Por ejemplo, desde la raíz del repositorio, para los hosts que leen `~/.agents/skills/`:

```powershell
$source = (Resolve-Path 'opencode/skills/herdr-orchestrator').Path
$parent = Join-Path $HOME '.agents/skills'
New-Item -ItemType Directory -Path $parent -Force | Out-Null
New-Item -ItemType Junction -Path (Join-Path $parent 'herdr-orchestrator') -Target $source
```

En Unix, crea el enlace con `ln -s "$PWD/opencode/skills/herdr-orchestrator" ~/.agents/skills/herdr-orchestrator` después de asegurar que existe el directorio padre. Usa una sola ruta de descubrimiento por host; si ya hay una skill con ese nombre, revisa su destino antes de instalar. El instalador enlaza también `opencode/commands/` a `~/.config/opencode/commands/`; si instalas OpenCode manualmente, coloca ahí `opencode/commands/herdr-orchestrator.md` para habilitar el comando.

Invoca la skill desde un panel administrado por Herdr. Por ejemplo:

> Configura Codex para optimizar únicamente `backend/` con `gpt-6.1-sol` y esfuerzo `high`, sandbox `workspace-write` y aprobación `on-request`. Configura OpenCode para auditar `frontend/` en Plan estricto, con `openai/gpt-6.1-sol` y variante `medium`. Hazlo en paralelo si son independientes.

Los identificadores de este ejemplo se revalidan con el catálogo efectivo. Si ambas tareas necesitan leer los mismos archivos mientras se modifican, elige Sequential o aísla una de ellas.

## Compatibility

**Codex como anfitrión.** Codex CLI 0.173.0 detectó y habilitó la copia de `~/.codex/skills/`; `$herdr-orchestrator` seguido de un encargo cargó sus instrucciones. En la prueba con el sandbox de Codex en Windows, el ejecutor de comandos recibió `PermissionDenied` al consultar Herdr, y no se crearon paneles. El flujo completo requiere que ese ejecutor pueda acceder al socket de la sesión, además de que la skill esté instalada. La tabla siguiente describe a Codex y los otros arneses **como agentes delegados**.

| Arnés | Descubrimiento | Modo y permisos | Límite |
| --- | --- | --- | --- |
| OpenCode V2 | Proveedores, modelos habilitados, variantes, agente y default por ubicación; conexiones registradas | Agente y modelo por sesión. Plan estricto usa una lista de herramientas de lectura permitidas y conserva sus restricciones | La verificación cubre las herramientas del agente, no código ejecutado por plugins ni un sandbox de SO. Identifica modelos de Console con tarifa publicada de cero; cobertura de Go/Go Plus, BYOK y uso adicional figuran como desconocidos cuando no hay evidencia |
| Codex CLI | Estado de login y `model/list` paginado con esfuerzos por modelo | Manual: `workspace-write` + `on-request`; Auto: `workspace-write` + `never`; Plan: `read-only` + `never`, con comprobación de `/plan` y `/status`; Bypass explícito | Plan no se anuncia como garantía estricta sin verificar todos los canales de herramientas en la plataforma |
| Claude Code | `auth status`; modelos y esfuerzo mediante `/model` en la sesión cuando se elige selector nativo | Plan con `--permission-mode plan`; Manual, Auto y Bypass solo si el CLI los anuncia | El catálogo depende de la cuenta. Plan nativo y controles de hooks no equivalen a solo lectura estricta. Plan y otro modo de permisos no son combinables |
| Kimi Code | Alias y esfuerzos declarados en la configuración; acceso y autenticación desconocidos | `--plan`, `--model`; permisos Default; esfuerzo mediante verificación en el panel cuando esté disponible | No hay comprobación automática de la cuenta ni garantía de solo lectura; `Ask When Needed` puede aprobar operaciones rutinarias |
| Otros | Según el adaptador local | Según las capacidades verificadas | Herdr debe reconocer el arnés y ofrecer lanzamiento interactivo con su CLI |

**Ámbito y Git.** `scope` delimita el encargo y entra en la validación de colisiones: no cambia por sí mismo los límites del sandbox nativo. Worktrees separados son copias aisladas para el trabajo normal de Git, no jaulas para procesos. Se crean en el directorio de ejecución, con `HEAD` separado y sin convertir cambios locales en commits. La ruta del worktree no cambia la pestaña. El contenido de una rama o worktree no se incorpora a otro automáticamente; el traspaso entre etapas es un resumen revisado. Si el siguiente agente necesita los archivos modificados, usa una ejecución secuencial en el mismo árbol o acuerda por separado la integración.

**Configuración y ejemplos.** Consulta [el contrato JSON](references/workflow.md), [la ejecución en paralelo](examples/backend-frontend.json), [el pipeline](examples/pipeline.json) y [cómo añadir un arnés](references/adapters.md).

## Verification

Para las pruebas locales, desde la raíz del repositorio:

```text
python -B -m unittest discover -s opencode/skills/herdr-orchestrator/tests -v
```

Las pruebas automatizadas usan adaptadores de prueba y directorios temporales; no requieren una cuenta. Las pruebas interactivas se ejecutan en una sesión Herdr de prueba identificada por nombre. Los pasos manuales pendientes están en [verificación de integración](references/workflow.md#integration-checks).

En OpenCode 2.4.5, `/herdr-orchestrator` pasó los argumentos al asistente, abrió el selector nativo y la opción **Cancelar** dejó intacto el panel de origen, sin crear paneles adicionales.

En Windows con Herdr 0.9.5 se verificó la ejecución en paralelo de OpenCode 2.4.5 (Plan con reglas de lectura por sesión) y Codex 0.173.0 (`workspace-write`, `on-request`), con evidencia aceptada en ambos paneles y foco conservado. Un pipeline de dos agentes OpenCode completó ambas fases: la segunda recibió el resultado revisado de la primera y solo arrancó tras su aceptación. También se verificaron un worktree basado en `HEAD` que preservó el árbol sucio de origen y la detección del diálogo de confianza de Claude Code 2.1.337, que quedó bloqueado sin aprobación automática. Kimi Code 2.0.2 se comprobó solo durante el descubrimiento local.
