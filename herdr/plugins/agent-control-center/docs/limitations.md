# Limitaciones conocidas (P0)

| Limitación | Efecto | Alternativa / plan |
|---|---|---|
| Reconocedores del Inbox basados en la forma de los diálogos, con fixtures sintéticos | Una versión nueva del arnés puede dejar de reconocerse | Sin reconocimiento exacto no hay botones: solo pantalla original y *Open pane*. Se validarán con capturas reales en F6 |
| Herdr solo marca `blocked` en diálogos que conoce | Algunas preguntas no llegan al Inbox | Revisar el panel; Activity muestra los cambios de estado |
| Aprobar el diálogo nativo de plan de Claude saca al agente de Plan | Cambia el modo del agente | Se avisa en la confirmación; no se ofrece para agentes registrados en Plan |
| `agent read` largo exige agente inactivo | Logs de un agente activo muestran solo la vista visible | Se cambia automáticamente a `visible` |
| Modelo/esfuerzo de agentes manuales | Solo Claude y Codex exponen datos en su transcripción | Se muestran como `inf`; si no, `?`. Nunca se inventan |
| Planes de OpenCode/Codex/Kimi | Se detectan si el agente (registrado en Plan) entrega el bloque `ACC-PLAN-BEGIN/END` | Los planes fuera de ese formato no se capturan |
| Ejecuciones creadas por la skill | Sus agentes aparecen como `reg` (también los de `%TEMP%\herdr-orchestrator-*`), pero Results no las lista y `advance`/`accept` exigen su panel de origen | Operarlas desde la skill |
| Skill `herdr-orchestrator` | Sigue en Python | Pasa a `acc core` cuando se valide S9 en sesiones con sandbox |
| Popup sin `HERDR_PANE_ID` | La autoexclusión no aplica al popup | El popup no es un agente: no aparece en `agent list` |
| Tokens y costos | No se muestran | P2 |
| Niveles Assisted/Smart/Autonomous del orquestador | No existen; la decisión es siempre del usuario | P1 |
| Hora en Activity | Relativa (`12s`, `5m`) | — |
