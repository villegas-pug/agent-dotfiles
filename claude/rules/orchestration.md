# Orquestación (solo Claude Code)

## Modelos

- `opusplan`: Opus planifica en plan mode; Sonnet implementa. No hay subagentes Planner/Developer.
- Subagentes globales: `Explore` (Haiku, sustituye al integrado), `code-reviewer` (Sonnet), `test-runner` (Sonnet).

## Delegación

Elige el recurso más barato que resuelva bien la tarea; la delegación depende de su `description` y no está garantizada.

- Investigación amplia (varios directorios o patrones) → `Explore`. Uno o dos archivos conocidos → léelos directamente. Lee tú los archivos críticos que `Explore` señale antes de decidir.
- Revisión sustancial (varios archivos, seguridad, lógica crítica) → `code-reviewer`. No para cambios triviales.
- Validación relevante → `test-runner`, solo con autorización para ejecutar pruebas; no repitas ejecuciones sin cambios intermedios.
- Cambios complejos: planifica antes (alcance y criterios de aceptación claros).

## Contexto y tokens

- Búsquedas selectivas y lectura parcial; no cargues archivos grandes, generados ni logs completos.
- Pide a los subagentes salidas breves y orientadas a decisiones.
- `/compact` al cerrar una fase (indica qué decisiones y estado conservar); `/clear` al cambiar de tarea.
- Mide el consumo con `/usage` y `/context`.
