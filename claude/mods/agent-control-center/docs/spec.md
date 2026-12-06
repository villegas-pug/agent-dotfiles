# Spec — Agent Control Center (mod de Claude Code, P0)

Especificación de referencia del mod `agent-control-center`. Cualquier cambio de alcance se refleja aquí antes de implementarse.

Leyenda de evidencia:
- **[V]**: verificado en Claude Code 2.1.337, Herdr 0.9.5 y Windows 11.
- **[D]**: solo en documentación oficial o en los tipos de la API.
- **[?]**: sin verificar.

## 1. Objetivo

Crear, delegar, monitorear, responder, aprobar y revisar agentes de IA que corren en paneles de Herdr, desde un panel de Claude Code y sin depender de skills conversacionales. Las operaciones rutinarias son código determinista. La IA solo interviene si el usuario elige un agente orquestador.

## 2. Historia y decisiones

El MVP F1–F5 fue un plugin TUI de Herdr con motor Rust (`herdr/plugins/agent-control-center`, retirado; queda en el historial de git, commit `92fce39`). Al revisarlo, el usuario decidió:

| Decisión | Motivo |
|---|---|
| Interfaz como **mod de Claude Code** | Es donde trabaja el usuario |
| Motor **en TypeScript dentro del mod** | Mismo patrón que `claude/mods/gitflow`: en cada equipo solo hacen falta Claude Code y Herdr, sin Rust ni Python |
| **UI con el estilo de gitflow** | Paleta, marco, secciones, banda y confirmaciones en línea |
| Se retira el plugin de Herdr (TUI, acciones, `prefix+a` y hook) | Lo sustituye el mod |
| La skill `herdr-orchestrator` sigue en Python y es independiente | La lógica de despliegue queda duplicada; es deuda aceptada (ver `limitations.md`) |

El código Rust es la **referencia del port**. Sus reglas de dominio se conservan idénticas, salvo los cambios de la §6.

## 3. Arquitectura

```
hooks/register.tsx      cablea eventos: session.start/end, /acc, ui.render Pane y AbovePrompt, ui.close
hooks/runtime.ts        opciones, PANE_ID y raíz de estado
hooks/state.ts          átomos de $.state (único acceso)
hooks/monitor.ts        sondeo single-flight con $.clock.every; actividad por diferencias
hooks/actions.ts        intenciones del usuario; único punto con efectos
hooks/herdr/            ejecución de herdr por argv y parseo de sus respuestas JSON
hooks/adapters/         descubrimiento y argv de lanzamiento por arnés (claude, codex, opencode, kimi)
hooks/domain/           lógica pura sin $: inbox, registry, plans, transcript, activity, contract
hooks/orchestration/    validación, plan, confirmación, despliegue, turnos, aceptación y lectura de ejecuciones de la skill
hooks/ui/               paleta, secciones, view-model, banda, panel y vistas
```

Reglas:
- `domain/*` y los parsers de `adapters/*` no importan nada que use `$`. Así se prueban de forma aislada.
- `$` no se guarda en objetos: siempre viaja como parámetro o en una closure.
- La UI solo lee estado. Los procesos los lanzan el monitor y las acciones.

## 4. Spike de plataforma (F0-mod)

| Comprobación | Resultado |
|---|---|
| `$.process.run` con `herdr`, `claude`, `codex` (`.exe`) | **[V]** exit 0, salida correcta |
| `$.process.run` con `opencode` y `kimi` (shims `.cmd` de npm o pnpm), sin shell | **[V]** exit 0. El motor resuelve `PATHEXT`; no hace falta `pwsh` ni `cmd /c` |
| `herdr agent list` y `herdr pane current --current` desde el mod | **[V]** JSON `{"id","result":{…}}` |
| `$.env.get('HERDR_PANE_ID')` | **[V]** `wA:p1` (panel de la sesión anfitriona) |
| `$.fs.write` fuera del cwd (`%LOCALAPPDATA%`) | **[V]** |
| `$.store.set(k, v, { ifVersion: 0 })` | **[V]** `{ isSet: true, version }`. Es compartido entre sesiones y atómico [D] |
| `crypto.subtle.digest('SHA-256')` | **[V]** vector `abc` correcto |
| `$.fs` append | **No existe** [D]. La actividad se reescribe con `ifVersion` y su tope es bajo |
| Responder el diálogo de permiso nativo de la propia sesión | **No es posible** [D]: los hooks `Ask` solo explican el diálogo |
| Clics en el panel mientras la sesión muestra un diálogo de permiso | **[?]** |

## 5. Requisitos funcionales P0

### 5.1 Detección y monitoreo
- R1. Listar todos los agentes de `herdr agent list`, cualquiera que sea su origen.
- R2. Clasificar cada dato como `det` (Herdr), `reg` (mod o skill), `inf` (transcripción nativa) o `?`. Nunca inventar valores.
- R3. Identidad estable por `terminal_id`; `pane_id` se actualiza. Un panel reutilizado no hereda ejecuciones de otra identidad.
- R4. La sesión anfitriona (`HERDR_PANE_ID`) se marca como **this session**.
- R5. Sondeo cada `refreshSec` (por defecto 3 s) solo con el panel abierto. La banda sondea cada 15 s. Las ejecuciones son single-flight.
- R6. Contadores: agentes, `working`, `blocked`, finalizados registrados, solicitudes del Inbox y planes pendientes.

### 5.2 Delegación
- R7. Formulario por agente: nombre, arnés, modelo, razonamiento, modo, permisos, cwd, tarea y dependencias.
- R8. Las opciones salen del descubrimiento, que se ejecuta al abrir Delegate o con Refresh, nunca en el sondeo. Caché en `$.store` con TTL de 10 min. Lo que no se puede consultar se marca como `native default`.
- R9. Validación portada; resumen con hash de confirmación SHA-256 del plan canónico. Solo se despliega tras confirmar, y el plan confirmado debe coincidir con el hash.
- R10. El despliegue va en la pestaña del panel anfitrión, sin tocar paneles existentes y sin duplicados en reintentos (candado en `$.store`).
- R11. Estrategias heredadas del planner: Parallel, Sequential, Collaborative, Pipeline y Auto.
- R12. Bypass requiere una confirmación aparte que explica qué se pierde, y es incompatible con Plan.

### 5.3 Comunicación
- R13. **Message**: `agent prompt --wait` con verificación de entrega. Herdr rechaza el envío si el agente está `blocked`.
- R14. **Orquestador**: un agente vivo puede marcarse como orquestador. *Ask orchestrator* le envía un mensaje `acc/v1` cuyo contexto va marcado como dato no confiable. La decisión sigue siendo del usuario.
- R15. Focus, Interrupt (`esc`) y Logs (si `agent_not_idle`, se pasa a la vista visible).

### 5.4 Inbox
- R16. Una solicitud por agente `blocked`, con texto visible, `matched_rule`, `state_change_seq` y huella de pantalla.
- R17. Solo hay botones si el reconocedor clasifica exactamente la pantalla. Nunca se ofrece "don't ask again", bypass ni elevación: esas opciones se muestran atenuadas y sin botón.
- R18. Toda respuesta pasa por una confirmación en línea.
- R19. Antes de enviar teclas:
  1. comprueba la frescura (seq y huella);
  2. reclama la deduplicación por (`terminal_id`, `state_change_seq`) en `$.store` con `ifVersion: 0`;
  3. envía;
  4. verifica la recepción.
- R20. La sesión anfitriona no tiene botones: "Responde en el diálogo de esta sesión".
- R21. Toda respuesta se audita en la actividad.

### 5.5 Planes y resultados
- R22. Fuentes de planes:
  - Claude: `ExitPlanMode` en la transcripción.
  - Cualquier arnés registrado en Plan: el bloque entre las líneas completas `ACC-PLAN-BEGIN` y `ACC-PLAN-END`.

  Cada plan guarda versiones, diff entre la anterior y la última, comentarios y exportación a Markdown.
- R23. Aprobar un plan registra la decisión y no cambia modo ni permisos. La aprobación del diálogo nativo de plan de Claude se retiene para los agentes registrados en Plan.
- R24. Results: la respuesta final se identifica por el marcador `HERDR-RESULT-*`. `accept` exige un fragmento nuevo de 12 o más caracteres. También están `advance` y `follow-up`.

### 5.6 Actividad
- R25. El monitor compara el estado de cada agente con el último visto y registra `agent_status_changed`; las acciones registran las operaciones del usuario. Formato JSONL `acc/v1`, con tope de 512 KiB y rotación a `activity.1.jsonl`. Escritura con `ifVersion` y reintento.

## 6. Cambios respecto al plugin Rust

| Antes (plugin) | Ahora (mod) |
|---|---|
| Hook de Herdr y pipe NDJSON | Sondeo. Sin ninguna sesión abierta no se registra actividad |
| Candados de archivo | `$.store` / `$.fs` con `ifVersion` |
| `json.rs` (paridad con el hash de Python) | Eliminado: la skill es independiente |
| Comprobación de `--version` en cada lectura de caché | Descubrimiento solo al abrir Delegate o con Refresh |
| TUI ratatui con *hitmap* | `Button`/`Input` del motor; confirmaciones en línea |
| `prefix+a`, overlay, popup y split | `/acc` y el botón `⤢` de la banda |
| Raíz `HERDR_PLUGIN_STATE_DIR` | `ACC_STATE_DIR` → `%LOCALAPPDATA%\agent-control-center` (`$XDG_STATE_HOME/agent-control-center` en Unix) |

## 7. Requisitos no funcionales
- N1. Sin shell: argv siempre. Nombres `[a-z][a-z0-9_-]{0,31}`. Límite de línea de comandos comprobado antes de lanzar.
- N2. No se guardan credenciales. Los perfiles excluyen tareas y autorizaciones.
- N3. Las salidas de los agentes no son confiables para autorizar nada.
- N4. Sin dependencias externas: solo la API `$` y las APIs web del entorno.
- N5. La UI se adapta sola al tamaño real del cuerpo (columnas y filas): tres tiers (compact, standard, expanded); ver §11.

## 8. Estado persistido

```
$.store (compartido entre sesiones, ≤4 MiB en total)
  discovery:<kind>:<cwdHash>   caché de descubrimiento (TTL 10 min)
  answered:<terminal>:<seq>    deduplicación del Inbox (se podan las de más de 24 h)
  lock:deploy                  candado de despliegue
  orchestrator                 orquestador elegido
  status:<terminal>            último estado visto (actividad por diferencias)

<raíz de estado>/
  runs/run-<id>/state.json     ejecuciones del mod
  plans/<terminal_id>.json     versiones y comentarios
  exports/<agente>-plan-vN.md  exportaciones
  activity.jsonl (+ .1)        auditoría
```

También se leen, solo en modo lectura, las ejecuciones de la skill en `%TEMP%\herdr-orchestrator-*`.

## 9. Contrato `acc/v1`

Objeto JSON con:
- `schema: "acc/v1"`;
- `kind`: `event`, `request`, `decision`, `plan`, `result` o `message`;
- `ts` en ms Unix;
- `agent`, `pane_id`, `workspace_id`, `event` y `data`.

## 10. Criterios de aceptación

1. `/acc` abre el panel; la banda muestra los contadores y `⤢` abre el panel.
2. Agents refleja `herdr agent list` con su procedencia y estado en `refreshSec` o menos.
3. Delegate despliega dos agentes verificados sin tocar paneles existentes. **[F6]**
4. Plan es de solo lectura efectiva, o queda rechazado o marcado como aproximación.
5. Inbox:
   - solo responde a pantallas reconocidas;
   - rechaza solicitudes obsoletas o duplicadas;
   - no tiene botones para la sesión anfitriona;
   - lo audita todo.
6. Plans: visor, versiones, diff y aprobación sin elevar permisos.
7. Message y Ask orchestrator verifican la entrega.
8. Tras reiniciar, el registro se concilia por `terminal_id`.
9. `claude plugin validate`, `tsc` y `claude plugin test` en verde, con la cobertura de dominio equivalente a la del Rust.
10. `install.ps1` enlaza el mod y otro equipo solo necesita Claude Code y Herdr.

## 11. Interfaz del panel (refactorización UI/UX)

Alcance: solo `hooks/ui/**`, el átomo `paneUi`, intents de interfaz y tests. Permisos, confirmaciones, comunicación con Herdr y reglas de negocio no cambian.

### 11.1 Disposición

Cuatro áreas sin marco propio (lo pone el motor): cabecera (1 fila), pestañas (1 fila), contenido (todas las filas libres) y pie (1 fila). Las seis pestañas siguen accesibles en cualquier tamaño.

El tier se elige solo con `bodyColumns` y `scroll.bodyRows` (`ui/layout.ts`, `pickLayout`):

| Tier | Condición | Filas fijas | Filas de lista |
|---|---|---|---|
| compact | cols < 60 o filas < 14 | 5 | filas − 5 |
| standard | resto | 8 | filas − 8 |
| expanded | cols ≥ 100 y filas ≥ 14 | 5 | filas − 5 (detalle a la derecha, lista 44 %) |

El botón `⤡ Compact` (banda sobre el prompt) es un selector manual aparte: no sustituye al tier automático. En compact no hay pie: Refresh, información y modo banda viven en `Actions ▾`.

### 11.2 Lista y navegación

- Una línea por agente: estado (glifo + color), nombre, `★` orquestador, `◂you` sesión actual, arnés, estado y edad. Los identificadores técnicos van en el detalle.
- La lista se ventanea a mano (el motor solo admite un `overflowY` por árbol). La rueda y las flechas mueven la selección y la ventana la sigue con el mínimo desplazamiento; `▲n`/`▼n` y las teclas `[` `]` pasan de página.
- Filtros por estado (`All`, `Active`, `Pending`, `Blocked`, `Done`), arnés y workspace; búsqueda por nombre, arnés o estado; orden por prioridad, actividad, nombre o estado.
- `Pending` = pide una decisión del usuario (aprobación o plan listo). `Blocked` = aprobación, bloqueo funcional o fallo. Una aprobación pendiente cuenta en ambos.
- Identidad de cruce siempre por `terminalId` (R3): solicitudes del Inbox y planes. Results se cruza por la ejecución registrada (`run` + nombre) que ya resolvió el registro, terminal primero.

### 11.3 Divulgación progresiva

- El detalle nace colapsado (en Inbox nace abierto: es el propósito de la pestaña). Se abre con `Details` o `t`; `⤢`/`z` abre el visor ampliado.
- Secciones plegables: Model & reasoning, Mode · sandbox · permissions, Workspace & cwd, Task & activity, IDs & source.
- Los campos desconocidos no ocupan filas: se agrupan en `Metadata unavailable (n)` y al abrirlos se listan con `?`. Nunca se inventa un valor.
- Leyenda de procedencia, atajos y notas de seguridad: `ⓘ` / `h`.

### 11.4 Acciones por estado

Primaria según el estado clasificado; el resto, rápidas y `Actions ▾` (`w`).

| Estado | Primaria | Efecto |
|---|---|---|
| Ready | Send task | abre el borrador de mensaje |
| Working | Output | lee el panel |
| Planning | View progress | lee el panel |
| Plan ready | Review plan | navega a Plans con ese plan |
| Approval required | Review request | navega al Inbox con esa solicitud |
| Blocked | Resolve | Inbox si hay solicitud; si no, enfoca el panel |
| Completed / Reviewing | View result / Review answer | Results si hay ejecución registrada; si no, Output |
| Failed / Unknown | Inspect | lee el panel |

Ninguna acción primaria aprueba, responde ni reenvía: solo navega, lee o abre un borrador. Todo efecto sigue pasando por `requestConfirm → confirmAction`. No existe «Retry» automático (ver `limitations.md`).

### 11.5 Color

violeta = navegación y planeación, azul = acciones y completado, verde = actividad y éxito, ámbar = solicitudes pendientes y bloqueos (antes rojo), rojo = errores y Failed, gris = secundario.

### 11.6 Estado de interfaz

Átomo `paneUi` (contrato en `types/index.d.ts`): filtros, búsqueda, orden, detalle abierto por pestaña, secciones abiertas, menú, información, visor y primera fila visible. Solo lo escriben intents de `features/pane-ui.ts`.

### 11.7 Teclas

| Ámbito | Teclas |
|---|---|
| Global | `1-6` pestañas · `r` refresh · `g` banda · `y`/`n` confirmar · `b` volver · `/` buscar · `s` orden · `t` detalle · `w` menú · `h` info · `z` visor · `[` `]` página · ↑ ↓ Re Pág Av Pág Inicio Fin selección |
| Agents | `f` `m` `l` `i` `o` `a` |
| Inbox | `f` `a` |
| Plans | `a` `c` `x` `k` `e` `d` |
| Results | `l` `v` `k` `a` `u` `p` |
| Delegate | `n` `d` `v` `l` |

Una tecla rápida solo actúa si su botón está dibujado: las acciones que quedan en `Actions ▾` se alcanzan con `w` y luego su tecla. Las teclas nuevas no pisan ninguna existente (con la misma tecla gana el último en silencio).

### 11.8 Medición antes/después

El arnés de pruebas no tiene motor de layout, así que las filas visibles se miden contando los botones `agent:*` que dibuja el árbol y comparando con el presupuesto del tier. Línea base (analítica, conteo de filas del árbol anterior): ≈ 30 filas fijas en estrecho y ≈ 14 en ancho; con 32 filas de cuerpo quedaban ≈ 2 agentes visibles; ahora 24. Con 20 filas: ≈ 0 antes, 12 ahora (los 11 caben).

Pendiente de verificar en vivo **[?]**: `ui.key` y `ui.scroll` sobre el Pane (flechas y rueda); si el motor no los entrega, quedan `[` `]`, `▲▼`, Tab y las teclas rápidas.

## 12. Revisión v2 — alcance reducido (en curso)

Origen: auditoría UI/UX aprobada por el usuario. Esta sección **prevalece** sobre §1, §5.2, §5.3 (R14), §5.5, §5.6 y §11 mientras dure la migración; al terminar la Fase 4 se reescriben las secciones afectadas y se elimina esta nota.

### 12.1 Propósito

Identificar y localizar agentes, monitorear su estado, comunicarse con ellos, revisar y decidir sus planes, responder permisos y preguntas, abrir su terminal y consultar su respuesta. No orquesta ni crea agentes: eso lo cubre la skill `herdr-orchestrator`.

### 12.2 Se elimina (no se oculta)

Delegate (R7–R12), orquestador (R14, `acc/v1` de tipo `message`), Results como run lifecycle (R24), Activity como vista (R25, se conserva la auditoría de decisiones R21), pestaña Plans con versiones, diff, comentarios y exportación (R22–R23), inferencia de modelo/esfuerzo/modo, filtros, orden, tiers de layout, `ⓘ` y visor ampliado de Agents.

### 12.3 Se conserva sin cambios de reglas

Inbox completo (R16–R21: reconocimiento exacto, frescura por `state_change_seq` + huella, deduplicación atómica, verificación de recepción, auditoría, sin botones para la sesión anfitriona), Message, Output, Focus, Interrupt, banda sobre el prompt, `refreshSec` y `palette`.

### 12.4 Identificación [V — Herdr 0.9.5]

Fuentes: `workspace list` (`workspace_id`, `label`, `number`), `tab list` (`tab_id`, `label`, `number`) y `agent list` (`terminal_title_stripped`, `cwd`, `tab_id`, `workspace_id`).

- Nombre principal: alias de Herdr → título de la terminal → `basename(cwd)`. El `pane_id` nunca es el nombre principal; solo aparece en Detalles.
- Etiquetas de workspace y tab son las de Herdr, no se derivan de los ids (opacos).
- Workspace actual: el del panel anfitrión (`HERDR_PANE_ID`), no el que tiene el foco.
- Rol orquestador/delegado: no verificable en Herdr, no se muestra.
- Caché de etiquetas con TTL de 30 s y refresco ante un id desconocido.

### 12.5 Navegación

Dos vistas: **Agents** (árbol por workspace, colapsable) e **Inbox** (solicitudes y planes; «Terminados» pendiente de Fase 2). Orden: workspace actual primero, luego urgencia y número de Herdr.

### 12.6 Pendiente de verificar en la Fase 0 [?]

1. ¿El plan de `ExitPlanMode` ya está en la transcripción mientras el agente espera el diálogo? Si no, el visor usa el texto del diálogo.
2. ~~`done` = sin ver~~ **[D]** documentado en la skill `herdr`: el servidor distingue `idle`/`done` por el estado «visto» y `agent focus` lo marca visto; las lecturas no.
3. «Pedir cambios»: ¿la opción «keep planning» admite texto o hay que enviar `agent prompt` después?
4. Metadatos de `pane list` por si existe un rol verificable.
