# Session Handoff

Mod de Claude Code que preserva y transfiere el contexto técnico de una sesión a otra, sin reconstruirlo y gastando los mínimos tokens. Una sola responsabilidad: guardar, revisar y retomar contexto. No gestiona Git, no guarda conversaciones y no monitoriza tokens.

## Uso

- `/handoff` abre o cierra el panel (mismo marco y paleta que GitFlow).
- **Save handoff** (`s`): reúne los hechos de la sesión y abre un borrador. Nada se guarda hasta confirmarlo.
- **Preview**: cada sección indica su procedencia (`✓ verified`, `◆ approved`, `~ inferred`) y se puede quitar con `✕ remove`. **Edit** abre el texto completo; **Reset** vuelve al original.
- **Save** guarda; **Save & Continue** guarda e inicia una sesión limpia con el handoff. La sesión original no se modifica y sigue disponible en `/resume`.
- **Resume** (`r`): valida el estado Git y pide confirmar solo si hay algo que advertir (rama distinta, commits nuevos, archivos modificados/renombrados/eliminados, commit inexistente) o si ya hay una conversación en curso. **Update** (`u`) regenera los hechos y conserva la narrativa. **Delete** (`d`) pide confirmación.
- Si el motor no permite abrir sesión nueva desde el panel, el handoff se deja en el prompt para revisarlo y enviarlo.

## Qué guarda

Un archivo Markdown por handoff en `<CLAUDE_CONFIG_DIR o ~/.claude>/handoffs/<proyecto>/<id>.md`, fuera del repositorio. El proyecto se identifica por el remoto normalizado (sin credenciales), o por la raíz del repositorio si no hay remoto; un handoff de otro proyecto nunca se lista ni se recupera.

Secciones (solo las que tienen contenido): objetivo, estado, requisitos, decisiones, plan aprobado, archivos, tareas, pruebas, errores y riesgos, próximos pasos y repositorio. Los hechos (archivos, tareas, pruebas, plan, Git) salen del transcript por código; nunca se inventan.

Se enmascaran credenciales (`$.session.redact`) antes de enviar texto al modelo y antes de guardar.

## Tokens

- Guardar, listar, validar, retomar y borrar: **0 tokens**.
- Única llamada a un modelo: **Haiku**, al pulsar Save (`ai = on`), con un digest acotado (~9 000 caracteres), `effort: low` y máximo 900 tokens de salida. Se cachea por contenido. Si falla, se guardan solo los hechos y se avisa; **nunca** se usa otro modelo ni se cambia el de la sesión.
- `ai = off`: ninguna llamada.

## Avisos y recuperación automática

- **Context Alert**: un toast discreto al superar `alertPercent` (80 por defecto) de la ventana de contexto; se rearma tras compactar. No muestra cifras continuas (eso es la statusline).
- **Auto checkpoint**: tras cada turno y tras `/compact` se guarda, solo si cambió, un puntero determinista (sesión, rama, HEAD, archivos tocados, plan). Aparece como `auto` en la lista y su Resume equivale a `/resume` de esa sesión. No hay timers ni resúmenes automáticos.

## Banda sobre el prompt

Una fila compacta, siempre visible junto a la de GitFlow: `◆ Handoff  ● 3 saved  last: nombre 2h ago  ✓ same HEAD  ◌ auto 5m`. Añade `⚠ save soon` al superar `alertPercent`. Con poco ancho se descartan primero los datos menos importantes; `⤢` (tecla `h`) abre el panel, y la banda se oculta mientras está abierto.

No usa timers ni tokens: se actualiza al terminar cada turno, reutilizando el Git que ya lee el checkpoint. Un commit hecho fuera de Claude se refleja en el siguiente turno.

## Configuración (`userConfig`)

| Clave | Por defecto | Descripción |
|---|---|---|
| `ai` | `on` | Resumen narrativo con Haiku al guardar |
| `alertPercent` | `80` | Umbral del aviso de contexto (0 lo desactiva) |
| `maxPerProject` | `20` | Tope de handoffs por proyecto (el checkpoint no cuenta) |
| `palette` | `auto` | `auto`, `dark` o `light` |

## Instalación

El mod vive en `claude/mods/session-handoff` y se carga mediante el marketplace local `claude/mods/.claude-plugin/marketplace.json`. `install.ps1` enlaza `claude/mods` en `~/.claude/mods`; consulta el README raíz de dotfiles.

## Estructura

```
hooks/register.tsx     cableado de eventos
hooks/actions.ts       casos de uso del panel
hooks/build.ts         handoff = hechos + narrativa
hooks/extract/         hechos deterministas y digest
hooks/summarize/       Haiku (única inferencia)
hooks/git/             lecturas de Git y validación
hooks/store/           formato Markdown y persistencia
hooks/ui/              panel (paleta de GitFlow)
hooks/alert.ts         aviso de contexto
hooks/ui/band.tsx      banda compacta sobre el prompt
hooks/checkpoint.ts    puntero de recuperación
```

`palette.ts` y `git/run.ts` son copias reducidas de los de GitFlow: los mods se cargan por separado y no se importan entre sí.
