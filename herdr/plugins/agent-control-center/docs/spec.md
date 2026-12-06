# Spec — Agent Control Center (P0)

Especificación de referencia para `agent-control-center` (plugin TUI), `herdr-orchestrator-core` (motor compartido) y la adaptación de la skill `herdr-orchestrator`. Todo cambio de alcance se refleja aquí antes de implementarse.

Leyenda de evidencia: **[V]** verificado en Herdr 0.9.5 / Windows 11 · **[D]** solo documentación oficial · **[?]** sin verificar.

## 1. Objetivo

Crear, configurar, delegar, monitorear, responder, aprobar y revisar agentes de IA en paneles de Herdr desde una interfaz TUI única, sin depender de skills conversacionales. Las operaciones rutinarias son código determinista; la IA solo interviene cuando se elige un agente orquestador.

## 2. Componentes

| Componente | Responsabilidad | Ubicación |
|---|---|---|
| `herdr-orchestrator-core` | Cliente Herdr (CLI + pipe), descubrimiento, adaptadores, validación de planes, despliegue, turnos, inbox, planes, registro, contrato `acc/v1`, actividad | `crates/herdr-orchestrator-core` |
| `acc` | Binario único: TUI (`acc tui`), CLI JSON (`acc core …`), hook de eventos (`acc hook event`), apertura de paneles (`acc open …`) | `crates/acc` |
| Plugin | Manifiesto `herdr-plugin.toml` que lanza `bin/acc` | raíz del plugin |
| Skill `herdr-orchestrator` | Flujo conversacional; delega en `acc core` cuando hay paridad | `opencode/skills/…`, `codex/skills/…` |

## 3. Resultados de F0 (spikes)

| Spike | Resultado | Evidencia |
|---|---|---|
| S1 Pipe | **[V] pasa** | `\\.\pipe\` + `HERDR_SOCKET_PATH`; NDJSON; `ping` 0,4 ms; `agent.list`, `session.snapshot`, `events.subscribe` → `subscription_started` |
| S2 Ratón | **[V] pasa** | crossterm `EnableMouseCapture` en pane `split`: `Down/Up(Left)`, `Moved`, rueda, `FocusGained`, `Resize` |
| S3 Popup | **[V] pasa** | `plugin.pane.open` por socket con `placement:"popup"`, `width:"60%"`, `height:"50%"`, ratón incluido. La CLI no admite `popup` |
| S4 Hook | **[V] pasa** | `[[events]] on="pane.agent_status_changed"` sin warnings. `HERDR_PLUGIN_EVENT_JSON={"event":"pane_agent_status_changed","data":{"type":…,"pane_id","workspace_id","agent_status","agent"}}`. Sin `seq`. ~40 ms por invocación |
| S5 Ruta | **[V] pasa** | `command = ["bin/acc", …]` sin `.exe` funciona; cwd = raíz del plugin |
| S6 Contexto | **[V] pasa** | `HERDR_PLUGIN_CONTEXT_JSON`: `workspace_id/label/cwd`, `tab_id/label`, `focused_pane_id/cwd/agent/status`, `invocation_source`, `correlation_id`. `HERDR_PLUGIN_STATE_DIR=%LOCALAPPDATA%\herdr\plugins\<id>` |
| S7 Transcripciones | **[V] pasa** | Claude JSONL: `message.model`, `effort`, `permissionMode`. Codex `rollout-*.jsonl`: `turn_context.{model,effort,approval_policy,sandbox_policy}` |
| S8 Explain | **[V] pasa** | `agent explain --json` → `matched_rule` (p. ej. `bash_permission_prompt`, `generic_permission_prompt`, `mcp_elicitation_prompt`). OpenCode: `screen_detection_skipped` (manda el hook) |
| S9 Sandbox | **parcial** | Desde el panel de Claude: `acc core preflight` resuelve la raíz `%LOCALAPPDATA%\herdr\plugins\agent-control-center` (= `HERDR_PLUGIN_STATE_DIR`) [V]. Falta invocarlo desde Codex workspace-write y OpenCode (F6, consume tokens). Bloquea el shim de la skill |

Desviaciones aprobadas en F0:
- **Toolchain**: VS Build Tools 2022 no incluye VC++ (`link.exe`). Se compila con `stable-x86_64-pc-windows-gnu` (rustup, sin admin). `scripts/build.ps1` lo selecciona en Windows.
- **Claude**: 2.1.337 anuncia `--model` (alias en la ayuda) y `--effort (low, medium, high, xhigh, max)`. El adaptador los usa; es una **divergencia intencional** respecto a la skill Python, que usaba el selector nativo.

Desviaciones de F2–F5:
- **Atajo**: Herdr 0.9.5 no documenta un tipo de atajo para acciones de plugin (`--default-config` solo describe `shell`, `pane` y `popup`). `prefix+a` usa `type = "shell"` con `herdr plugin action invoke open --plugin agent-control-center`.
- **install.ps1**: no se modifica. Es un script de enlaces de archivos y enlazar un plugin es un paso puntual (`herdr plugin link`); se documenta en el README.
- **Contexto del pane**: S6 verificó `HERDR_PLUGIN_CONTEXT_JSON` en procesos de acción, no en el pane abierto. `acc open` reenvía `ACC_CALLER`, `ACC_CWD` y `ACC_WORKSPACE` mediante `env` de `plugin.pane.open` [V: el destino `wA:p1` aparece en Delegate].
- **Teclas del Inbox**: si la opción anuncia un atajo en pantalla (`(y)`, `(esc)`), se envía ese atajo; si no, el número de opción.
- **Aprobación de planes en el Inbox**: aprobar el diálogo nativo de Claude saca al agente del modo Plan. Se avisa en la confirmación y no se ofrece para agentes **registrados** en Plan.
- **Dependencias**: sin `toml` ni `pulldown-cmark` (visor Markdown propio mínimo). `ratatui` reexporta `crossterm`.
- **Diff de planes**: compara la versión anterior con la última (`v(N-1)↔vN`).

## 3.1 Verificación posterior (F5)

| Comprobación | Resultado |
|---|---|
| `cargo test --workspace` | **[V]** 77 tests (56 core + 21 TUI), snapshots `TestBackend` 80×24, 120×32 y 200×60, hitmap |
| `cargo clippy --workspace --all-targets -D warnings`, `cargo fmt` | **[V]** limpio |
| `herdr plugin link` | **[V]** sin warnings: 3 acciones, 3 panes, 1 hook |
| Overlay vía acción `open` | **[V]** TUI visible, clics en pestañas y filas, destino propagado |
| `herdr/config.toml` con `prefix+a` | **[V]** `server reload-config` → `applied`, sin diagnósticos (la config está enlazada por symlink). Pulsar `prefix+a`: **[?]** pendiente de prueba manual |
| Paridad `acc core` ↔ `orchestrate.py` | **[V]** `profile` idéntico; `plan` idéntico campo a campo y **mismo hash de confirmación** (codex + opencode, objetivo con caracteres no ASCII); mismos errores de validación; `preflight` sin claves perdidas (Rust añade `state_root`, `model_input`, `model_hints`, `efforts`, `default_model`, `terminal_id`) |
| Ejecuciones de la skill Python (`%TEMP%\herdr-orchestrator-*`) | **[V]** se leen como `RunState` (también registros antiguos sin `verification`) y sus agentes aparecen como `reg` en solo lectura |
| Hook → `activity.jsonl` | **[V]** eventos `agent_status_changed` reales |
| `acc core preflight` | **[V]** descubrimiento real: claude 2.1.337 (modelo libre, esfuerzos de `--help`), codex 0.173.0 (8 modelos), opencode 2.4.5 (34), kimi 2.0.2 (4) |
| Planes de Claude (`ExitPlanMode` en transcripción) | **[V]** detectado en una sesión manual |
| Popup Inbox y split Monitor desde el manifiesto | **[?]** S3 los validó por socket; sin prueba manual con `acc` |
| Respuesta real del Inbox (envío de teclas) | **[?]** reconocedores con fixtures sintéticos; se valida en F6 |
| Despliegue real (Delegate → `start`) | **[?]** cubierto por tests con `FakeHerdr`; se valida en F6 |

## 4. Requisitos funcionales P0

### 4.1 Detección y monitoreo
- R1. Listar todos los agentes de `agent.list`, cualquiera que sea su origen.
- R2. Clasificar cada dato como **detected** (Herdr), **registered** (plugin o skill), **inferred** (transcripción nativa) o **unknown**. Nunca inventar.
- R3. Identidad estable por `terminal_id`; `pane_id` se actualiza.
- R4. Excluir los paneles del propio plugin.
- R5. Actualización por eventos del pipe; respaldo por sondeo de `agent.list` cada 2 s solo si el pipe falla.
- R6. Contadores: agentes, activos (`working`), pendientes (`blocked`), finalizados (`Completed` registrados).

### 4.2 Delegación
- R7. Formulario por agente con: nombre, arnés, modelo, razonamiento, modo, permisos, cwd, tarea, dependencias. Proveedor implícito en el modelo cuando el arnés lo expone.
- R8. Las opciones salen del descubrimiento (sin catálogos fijos). Lo no consultable se marca como `native default · not queryable`.
- R9. Validación con el planner portado; resumen con hash de confirmación; despliegue solo tras confirmar.
- R10. Despliegue en la pestaña del panel de origen sin tocar paneles existentes; sin duplicados en reintentos.
- R11. Estrategias Parallel, Sequential, Collaborative, Pipeline y Auto (heredadas del planner).

### 4.3 Comunicación
- R12. "Message": `agent prompt` con verificación (`--wait`). Herdr rechaza el envío si el agente está `blocked`.
- R13. Orquestador: se puede marcar un agente vivo como orquestador. "Ask orchestrator" envía un mensaje `acc/v1` con el contexto. La decisión sigue siendo del usuario.

### 4.4 Inbox
- R14. Una solicitud por agente `blocked`: texto visible, `matched_rule`, `state_change_seq` y hash de pantalla.
- R15. Botones con teclas solo si el reconocedor del adaptador clasifica exactamente la pantalla. Nunca se ofrece "don't ask again", bypass ni elevación.
- R16. Guarda de frescura (seq + hash) y deduplicación por (`terminal_id`, `state_change_seq`) antes de enviar teclas.
- R17. Toda respuesta se audita en `activity.jsonl`.

### 4.5 Planes y resultados
- R18. Fuentes: Claude (`ExitPlanMode` en la transcripción de la sesión, o su archivo en `~/.claude/plans`), y para cualquier arnés en modo Plan registrado, el bloque delimitado por líneas `ACC-PLAN-BEGIN`/`ACC-PLAN-END` que pide el encargo (incluye OpenCode).
- R19. Aprobar un plan no cambia el modo ni los permisos.
- R20. Results: respuesta final por marcador `HERDR-RESULT-*`; `accept` requiere un fragmento nuevo de 12 o más caracteres.

### 4.6 Actividad
- R21. El hook de eventos es el único escritor de cambios de estado; la TUI añade solo operaciones del usuario. Escritura de una línea con bloqueo.

## 5. Requisitos no funcionales
- N1. Sin shell: argv siempre; nombres `[a-z][a-z0-9_-]{0,31}`.
- N2. Sin credenciales persistidas; los perfiles excluyen tareas y autorizaciones.
- N3. Las salidas de los agentes no son confiables para autorización.
- N4. Dependencias mínimas: `ratatui` (con `crossterm`), `serde`, `serde_json`, `sha2`. Sin tokio.
- N5. La TUI se adapta: ≥120 columnas (dos columnas), 80–119 (apilado), <80 (compacto).

## 6. Estado persistido

Raíz por orden de resolución: `ACC_STATE_DIR` → `HERDR_PLUGIN_STATE_DIR` → `%LOCALAPPDATA%\herdr\plugins\agent-control-center` (Windows, igual al de Herdr [V]) / `$XDG_STATE_HOME/agent-control-center` (Unix) → `%TEMP%\agent-control-center` (si lo anterior no es escribible).

```
<root>/
  runs/run-<id>/state.json     # ejecución (port de la skill)
  runs/run-<id>/operation.lock
  activity.jsonl               # auditoría
  inbox-answered.json          # deduplicación de respuestas
  plans/<terminal_id>.json     # versiones y comentarios de un agente
  exports/<agente>-plan-vN.md  # exportaciones
  orchestrator.json            # orquestador elegido
  locks/                       # bloqueos de arranque
  cache/discovery-<kind>-<cwd>.json  # TTL 10 min, invalida por versión del CLI
```

## 7. Contrato `acc/v1`

Objeto JSON con `schema: "acc/v1"`, `kind` (`event|request|decision|plan|result|message`), `ts` (ms Unix), `agent` (nombre o `terminal_id`) y `data`. Lo usan `activity.jsonl` y los mensajes al orquestador.

## 8. Criterios de aceptación P0

Ver sección 9 del plan aprobado; resumen verificable:
1. `herdr plugin link` sin warnings; `prefix+a` abre el overlay.
2. Agents refleja `agent.list` con su procedencia y estado en ≤2 s.
3. Delegate despliega dos agentes verificados sin tocar paneles existentes.
4. Plan es de solo lectura efectiva o queda rechazado o marcado como aproximación.
5. Inbox: solo responde a pantallas reconocidas, rechaza solicitudes obsoletas o duplicadas y audita todo.
6. Plans: visor y aprobación sin elevar permisos.
7. Message y Ask orchestrator verifican la entrega.
8. Tras un reinicio, el registro se concilia por `terminal_id`.
9. La skill funciona sobre `acc core` con paridad.
10. `cargo test` en verde, con snapshots de la TUI y el hitmap.
