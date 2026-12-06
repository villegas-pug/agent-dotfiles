# Compatibilidad

Leyenda: **[V]** verificado en esta máquina (Windows 11, Herdr 0.9.5) · **[D]** documentación oficial · **[?]** sin verificar.

## Herdr

| Capacidad | Estado | Notas |
|---|---|---|
| Herdr 0.9.5 standalone | [V] | Plugins en Windows: *preview / best-effort* [D] |
| Pipe NDJSON `\\.\pipe\` + `HERDR_SOCKET_PATH` | [V] | Suscripción a eventos; respaldo por sondeo cada 2 s |
| Overlay con ratón | [V] | Prueba manual con `acc` |
| Popup (`inbox`) y split (`monitor`) | [V] socket (S3/S2) · [?] con `acc` | La CLI no admite `--placement popup` |
| Hook `pane.agent_status_changed` | [V] | Escribe `activity.jsonl` |
| Atajo de acción de plugin | — | No documentado; se usa `type = "shell"` |
| Linux / macOS | [?] | Socket Unix implementado, sin probar |

## Arneses

| Arnés | Versión probada | Modelo | Razonamiento | Plan | Inbox |
|---|---|---|---|---|---|
| Claude Code | 2.1.337 | libre (`--model`, alias de `--help`) | `--effort` de `--help` | `--permission-mode plan` | reconocedor [?] (fixtures sintéticos) |
| Codex CLI | 0.173.0 | catálogo (`app-server` `model/list`) | por modelo | sandbox `read-only` + `never` | reconocedor [?] (usa atajos `(y)`/`(esc)`) |
| OpenCode | 2.4.5 | catálogo (API local) | variantes | reglas estrictas de solo lectura | sin reconocedor: solo pantalla y *Open pane* |
| Kimi Code | 2.0.2 | catálogo (`provider list`) | punto de control nativo | `--plan` (aproximado) | sin reconocedor |

Integraciones de Herdr instaladas: claude v11, codex v10, kimi v8, opencode v13.

## Toolchain

- Rust 1.100 (rustup). En Windows sin VC++ se compila con `stable-x86_64-pc-windows-gnu`.
- Dependencias: `ratatui` 0.30 (con `crossterm` 0.29), `serde`, `serde_json`, `sha2` 0.11.
