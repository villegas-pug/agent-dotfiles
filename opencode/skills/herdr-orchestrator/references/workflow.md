# Workflow contract

Usa UTF-8 y entrega un objeto JSON por stdin a los comandos que lo requieren. Si el host necesita un archivo de paso, usa un directorio temporal privado y pasa el archivo como entrada; no interpolar tareas o rutas en comandos. `-B` evita archivos de caché junto a la skill.

| Comando de `scripts/orchestrate.py` | Entrada y resultado |
| --- | --- |
| `preflight` | Devuelve contexto del panel, geometría, Git y capacidades por arnés. |
| `plan` | Recibe configuración y devuelve resumen normalizado, opciones de arranque, dependencias, estado de autenticación verificado por agente y `confirmation`. |
| `start --confirmation ID` | Recibe la misma configuración; revalida antes de crear worktrees, sesiones nativas o paneles. Devuelve `run`; lo escribe también en stderr al crear el registro. |
| `inspect RUN` | Muestra el último estado persistido sin enviar tareas. |
| `advance RUN [--timeout-ms 20000]` | Envía el turno únicamente a agentes listos con dependencias aceptadas o espera un cambio nativo. |
| `read RUN NAME [--visible]` | Lee la terminal del agente; usa `--visible` en un bloqueo. No muestres al usuario secretos o códigos de inicio que veas en la terminal. |
| `verify RUN NAME` | Recibe `{"evidence":"..."}` después de confirmar modo, modelo, esfuerzo o permisos pendientes en el selector nativo. |
| `accept RUN NAME` | Recibe `{"evidence":"fragmento visible nuevo","summary":"resumen revisado"}`. Cita la respuesta nativa si está disponible; si el enunciado también contiene la frase, cita la línea de salida con su prefijo visible. Solo entonces cuenta como Completed y habilita dependientes. |
| `follow-up RUN NAME` | Recibe `{"task":"Corrección o revisión acotada"}`. Se envía con el siguiente `advance`; no procede si una etapa dependiente ya comenzó. |
| `pause RUN` / `resume RUN` | Controlan nuevos envíos; no detienen ni reanudan procesos del panel. |
| `profile` | Recibe una configuración y devuelve preferencias reutilizables, excluyendo tareas, objetivos, rutas, concesiones de autorización y datos de ejecución. No las guarda automáticamente. |

Ejemplo de un plan en PowerShell, ejecutado dentro de Herdr:

```powershell
$skill = Join-Path (Get-Location) 'opencode/skills/herdr-orchestrator'
Get-Content -Raw -Encoding utf8 "$skill/examples/pipeline.json" |
  python -B "$skill/scripts/orchestrate.py" plan
```

Cada objeto en `agents` requiere `harness`; si no hay `objective`, también requiere `task`. En equipos, especifica una tarea distinta para cada agente. `name` se genera si falta; `mode` toma `Plan`, `permission` toma `Default`, `cwd` toma el directorio del panel y `isolation` toma `shared`. Un `model` vacío usa el default; `native` espera configuración y evidencia en el panel. Para un modelo explícito usa el ID del catálogo (en OpenCode, `provider/model`). `effort` debe pertenecer a ese modelo. `native_agent` requiere que el adaptador lo haya descubierto. `scope` es una lista de rutas relativas; `depends_on` una lista de nombres; `deliverable` es obligatorio en Pipeline.

Usa `allow_plan_approximation`, `allow_unknown_auth`, `confirm_bypass`, `allow_compact` y `ack_dirty_baseline` solo tras las confirmaciones correspondientes. Los perfiles se vuelven a configurar y validar; importar un perfil no concede permisos ni inicia tareas.

### Recovery

Un fallo de transporte puede ocurrir después de aplicar una operación. Usa `inspect` y el panel identificado para reconciliarla. Un resultado ambiguo no se reenvía; la revisión exige actividad posterior y evidencia nueva. Si un proceso se interrumpió dejando `operation.lock` o un bloqueo de pestaña, confirma que su PID no sigue activo y que ya inspeccionaste el resultado antes de quitar exclusivamente ese bloqueo. Guarda los resultados que te interesen antes de limpiar; el registro local puede contener tareas y resultados, así como ubicaciones de worktrees. No borres su directorio si un worktree sigue asociado a Git. La skill no hace limpieza automática.

La lectura de resultados está limitada por el historial que expone cada terminal. El transporte CLI de Herdr rechaza entradas que exceden un margen seguro; reduce o segmenta contenido revisado en turnos sin reenviar uno ambiguo. No hay una garantía de visibilidad instantánea del estado si el propio agente está en segundo plano o el usuario opera sobre él.

### Integration checks

Repite cada escenario en una sesión de prueba independiente con cuentas y versiones representativas. Distingue verificación local de cobertura en otros sistemas:

- Invoca desde OpenCode, Codex, Claude y Kimi; comprueba los selectores del host o el flujo numerado, edición, cancelación y que no se creen recursos antes de confirmar.
- Lanza un agente y luego dos de arneses distintos. Comprueba nombres, CWD, permisos, continuidad del foco, capturas y resultados. Repite con una pestaña estrecha.
- Confirma catálogos, default, filtros por proveedor, esfuerzo válido e inválido, autenticación ausente/desconocida y checkpoints; comprueba permisos efectivos antes del primer turno.
- Comprueba Parallel, Sequential, Collaborative y Pipeline. Bloquea un agente para revisar aprobación, deja terminar una rama independiente y verifica que no se duplique un envío ambiguo.
- Comprueba un worktree con estado limpio y sucio, revalidación, exclusión de cambios sin commit, colisiones y ausencia de integración automática.
- Repite en Windows y en Unix con la versión de Herdr TUI soportada. Hasta probar la ruta completa en un entorno, trátala como pendiente.
