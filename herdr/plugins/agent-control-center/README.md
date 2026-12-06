# Agent Control Center

Plugin TUI para **Herdr 0.9.5** que permite crear, delegar, supervisar, responder y revisar agentes de IA (Claude Code, Codex CLI, OpenCode, Kimi Code) desde una única interfaz con ratón y teclado. Las operaciones rutinarias son código determinista (`herdr-orchestrator-core`); la IA solo interviene si eliges un agente orquestador.

> Estado: **P0 (MVP)**. Lo verificado y lo pendiente está en [`docs/spec.md`](docs/spec.md#31-verificación-posterior-f5); las limitaciones, en [`docs/limitations.md`](docs/limitations.md).

## Instalación

Requisitos: Herdr ≥ 0.9.5 y Rust (rustup). En Windows sin enlazador MSVC, `build.ps1` usa el toolchain GNU (`rustup toolchain install stable-x86_64-pc-windows-gnu`).

```powershell
# 1. Compilar (y opcionalmente probar) → bin/acc(.exe)
pwsh herdr/plugins/agent-control-center/scripts/build.ps1 -Test

# 2. Enlazar el plugin (una vez; `link` no ejecuta [[build]])
herdr plugin link "$PWD/herdr/plugins/agent-control-center"

# 3. Activar el atajo prefix+a (herdr/config.toml ya está enlazado por install.ps1)
herdr server reload-config
```

Tras cambiar el código, basta con repetir el paso 1.

## Uso

| Entrada | Cómo | Placement |
|---|---|---|
| Panel principal | `prefix+a` · `herdr plugin action invoke open --plugin agent-control-center` | overlay |
| Inbox rápido | acción `inbox` | popup 80%×70% |
| Monitor lateral | acción `monitor` | split compacto |
| Pestaña o zoom | `?` → *Open as tab* / *Open zoomed* | tab / zoomed |

Pestañas: **Agents** (todos los agentes de Herdr con procedencia `reg`/`det`/`inf`/`?`), **Inbox** (solicitudes de agentes bloqueados), **Plans** (visor Markdown, versiones y diff), **Results** (respuestas por aceptar), **Activity** (auditoría) y **+ Delegate** (formulario por agente con opciones descubiertas en vivo).

Todo es clicable; el teclado es complementario: `1-6`/`Tab` pestañas, `j/k` selección, `Enter` abrir panel, `m` mensaje, `l` salida, `A` orquestador, `?` ayuda, `q`/`Esc` cerrar.

## Garantías de seguridad

- **Inbox**: solo ofrece botones si reconoce exactamente el diálogo. Nunca ofrece "don't ask again", auto-accept ni bypass. Antes de enviar teclas comprueba que la solicitud sigue vigente (`state_change_seq` y huella del diálogo), responde una sola vez y lo audita todo en `activity.jsonl`. Cada respuesta pide confirmación.
- **Planes**: aprobar registra tu decisión; no cambia modo ni permisos.
- **Bypass**: requiere autorización explícita en un diálogo aparte y no es compatible con Plan.
- **Argumentos**: siempre como argv, sin shell; nombres e identificadores validados.
- **Orquestador**: recibe el contexto como datos no confiables y nunca decide por ti.

## CLI `acc core` (compartida con la skill)

Interfaz JSON compatible con `orchestrate.py` de la skill `herdr-orchestrator`. La entrada va por stdin y los errores salen como `{"error":{"code","message"}}` con código 1.

```text
acc core preflight | plan | profile | start --confirmation T
acc core inspect RUN | advance RUN [--timeout-ms N] | pause RUN | resume RUN
acc core read RUN AGENT [--visible] | verify RUN AGENT | accept RUN AGENT | follow-up RUN AGENT
        [--caller PANE]   # planifica en otro panel (ejecución propiedad del plugin)
```

La skill seguirá usando su implementación Python hasta validar S9 (invocación desde sesiones con sandbox); ver `docs/spec.md`.

## Estado y datos

Raíz: `ACC_STATE_DIR` → `HERDR_PLUGIN_STATE_DIR` → `%LOCALAPPDATA%\herdr\plugins\agent-control-center` (Unix: `$XDG_STATE_HOME/agent-control-center`) → temporal. No se guardan credenciales.

## Desarrollo

```powershell
cargo +stable-x86_64-pc-windows-gnu test --workspace
cargo +stable-x86_64-pc-windows-gnu clippy --workspace --all-targets -- -D warnings
# Volcado de pantallas de la TUI (ACC_DUMP_SIZE=200x60 opcional)
cargo +stable-x86_64-pc-windows-gnu test -p acc dump_screens -- --ignored --nocapture
```

Estructura: `crates/herdr-orchestrator-core` (motor sin UI) y `crates/acc` (binario: TUI, `core`, `hook event`, `open`). Consulta la compatibilidad en [`docs/compatibility.md`](docs/compatibility.md).
