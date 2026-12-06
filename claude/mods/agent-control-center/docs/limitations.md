# Limitaciones conocidas (P0)

| Limitación | Efecto | Alternativa / plan |
|---|---|---|
| Un mod no puede responder el diálogo de permiso nativo de su propia sesión | La sesión anfitriona no tiene botones en el Inbox | Se responde en su propio diálogo; el mod gestiona el resto de agentes |
| [?] Clics en el panel mientras la sesión anfitriona espera una aprobación | Sin verificar | Se comprobará en la prueba en vivo |
| Reconocedores del Inbox basados en la forma de los diálogos, con fixtures sintéticos | Una versión nueva del arnés puede dejar de reconocerse | Sin reconocimiento exacto no hay botones: solo pantalla y *Open pane*. Se validarán con diálogos reales |
| Solo Claude y Codex tienen reconocedor | OpenCode y Kimi muestran la pantalla sin botones | Responder en el panel del agente |
| Herdr solo marca `blocked` en diálogos que conoce | Algunas preguntas no llegan al Inbox | Revisar el panel; Activity muestra los cambios de estado |
| Aprobar el diálogo nativo de plan de Claude saca al agente de Plan | Cambia el modo del agente | Se avisa al confirmar; no se ofrece para agentes registrados en Plan |
| Activity se registra solo con alguna sesión de Claude abierta | Huecos de auditoría con todas cerradas | Aceptado |
| Sondeo de Herdr por procesos | Coste por ciclo | Intervalo corto solo con el panel abierto; la banda usa 15 s |
| `advance` no espera a que el turno termine | El estado se actualiza al pulsar *Advance* de nuevo | Evita bloquear el panel durante minutos |
| Catálogo de Codex por `codex debug models` | Si un cambio de versión lo retira, no hay catálogo | Se usa el selector nativo (`/model`) y se anota |
| Lógica de despliegue duplicada con la skill `herdr-orchestrator` (Python) | Dos implementaciones independientes | Deuda aceptada; los tokens de confirmación no son intercambiables |
| Ejecuciones creadas por la skill | Se muestran en solo lectura | Operarlas desde la skill |
| `CLAUDE_CODE_PLUGIN_DIRS` usa el separador de rutas de la plataforma | `settings.json` compartido usa `;` (Windows) | En Linux/macOS ajustar a `:` o instalar desde un marketplace local |
| Modelo/esfuerzo de agentes no registrados | Solo Claude y Codex exponen datos en su transcripción | Se muestran como `inf`; si no, `?`. Nunca se inventan |
| Tokens, costos y niveles de autonomía del orquestador | No existen; la decisión es siempre del usuario | P1/P2 |
| Un solo `overflowY="scroll"` por árbol (solo terminal) | No hay lista y detalle con desplazamiento independiente a la vez | La lista se ventanea a mano; el único `overflowY` vive en los visores (`⤢`) |
| Sin popovers ni clic derecho en terminal | No hay menús contextuales flotantes | `Actions ▾` es una fila inline bajo la barra de acciones |
| Una tecla rápida solo actúa si su botón está dibujado | Las acciones dentro de `Actions ▾` no tienen atajo directo | `w` abre el menú y muestra sus teclas |
| El tamaño del panel lo decide el motor | No se pide más espacio (`rows`/`columns`) | El layout se adapta a `bodyColumns` × `scroll.bodyRows` |
| [?] Flechas y rueda dependen de `ui.key` y `ui.scroll` sobre el Pane | Sin verificar en vivo | Plan B: `[` `]`, `▲▼`, Tab y teclas rápidas |
| Sin «Retry» automático | Un agente fallido no se relanza solo | `Inspect` y un mensaje o seguimiento escritos por el usuario |
