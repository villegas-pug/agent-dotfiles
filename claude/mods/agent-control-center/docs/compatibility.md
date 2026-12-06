# Compatibilidad

Leyenda: **[V]** verificado en esta máquina (Windows 11, Claude Code 2.1.337, Herdr 0.9.5) · **[T]** cubierto por tests con Herdr simulado · **[?]** sin verificar.

## Plataforma del mod

| Capacidad | Estado | Notas |
|---|---|---|
| `$.process.run` con `herdr`, `claude`, `codex` | [V] | Spike F0-mod |
| Shims `.cmd` (OpenCode, Kimi) con argumentos con comillas, `%` y `&` | [V] | Sonda con un `.cmd` de eco |
| `opencode api get` con ubicación codificada | [V] | |
| `codex app-server` por stdin | [V] no sirve | Termina al cerrar stdin antes de responder `model/list` |
| `codex debug models` | [V] | JSON de ~0,8 MB; se ocultan los modelos `hide` |
| `$.store` con `ifVersion` (dedup del Inbox, candados) | [V] | |
| `$.fs.write` crea carpetas | [D] | Tipos de 2.1.337 |
| Panel con clics durante un diálogo de permiso de la sesión | [?] | |
| Linux / macOS | [?] | Separador de `CLAUDE_CODE_PLUGIN_DIRS` |

## Arneses

| Arnés | Versión probada | Modelo | Razonamiento | Plan | Inbox |
|---|---|---|---|---|---|
| Claude Code | 2.1.337 | libre (`--model`, alias de `--help`) | `--effort` de `--help` | `--permission-mode plan` | reconocedor [T] |
| Codex CLI | 0.173.0 | catálogo (`codex debug models`) | por modelo | sandbox `read-only` + `never` | reconocedor [T] (atajos `(y)`/`(esc)`) |
| OpenCode | 2.4.5 | catálogo (API local) | variantes | reglas estrictas de solo lectura | sin reconocedor |
| Kimi Code | 2.0.2 | catálogo (`provider list`) | punto de control nativo | `--plan` (aproximado) | sin reconocedor |

Despliegue, envío, aceptación, pausa y entregas ambiguas: [T]. Despliegue real con agentes: pendiente de la prueba E2E.
