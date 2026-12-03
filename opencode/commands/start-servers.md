---
description: Detecta apps frontend/backend del proyecto y levanta en desarrollo las seleccionadas
agent: build
---

Eres el punto de entrada del flujo para levantar apps de desarrollo del proyecto actual.

Carga el skill `start-dev-servers` y sigue sus instrucciones al pie de la letra (detección, verificación previa de puertos, detención delegada, lanzamiento en segundo plano).

Argumentos recibidos: `$ARGUMENTS`

Comportamiento segun argumentos:

1. Sin argumentos o `list` (`/start-servers`):
   - Ejecutar la accion `list` y mostrar la tabla de apps detectadas.
   - Preguntar que apps levantar o cancelar.

2. Con nombres o rutas de app (`/start-servers web api`):
   - Ejecutar la accion `up` solo para esas apps.

3. Con `all` (`/start-servers all`):
   - Mostrar la tabla completa y pedir confirmacion explicita antes de `up-all`.

4. Con cualquier otro argumento:
   - Rechazar con mensaje claro indicando los valores validos: vacio, `list`, nombres/rutas de app o `all`.

Importante:

- Nunca levantar una app cuyo puerto ya esta ocupado ni moverla a otro puerto.
- Si una app ya esta desplegada, informar y ofrecer detenerla mediante `kill-session-processes`, con su confirmacion.
- Nunca instalar dependencias, compilar ni ejecutar pruebas como parte del flujo.
