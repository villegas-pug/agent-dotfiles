---
name: prompt-augmenter
description: Enriquece una solicitud base con uno o varios augmenters elegidos por el usuario y ejecuta la solicitud resultante. Usar cuando se invoque prompt-augmenter o se pida seleccionar criterios reutilizables antes de realizar una tarea.
---

# Prompt Augmenter

El prompt base es siempre la intención principal. Los augmenters solo agregan criterios para cumplirla; no agregan funcionalidades ni sustituyen el objetivo. Las reglas y el flujo de selección son los mismos en Codex, OpenCode y Claude Code; solo cambia la herramienta de selección de cada arnés.

## Flujo de selección

1. **Obtén el prompt base primero.** Usa los argumentos de la invocación o la solicitud explícita del usuario. Distingue la tarea de los nombres técnicos indicados como selección. Si falta la tarea o no queda claro cuál es, pide solo el prompt base y espera; conserva las selecciones ya indicadas.
2. **Respeta la elección directa.** Si el usuario indicó uno o más nombres técnicos, omite las sugerencias y pasa a la aplicación con esa selección. Si alguno es desconocido, muestra el catálogo y pide corregir u omitir solo los desconocidos antes de actuar; conserva los válidos. Si el usuario pide ver el catálogo, abre la selección manual. Si pide continuar sin criterios adicionales, pasa a la aplicación sin referencias.
3. **Sugiere solo lo que aporte a esta tarea.** Usa el catálogo para identificar criterios según el objetivo, el entregable y las partes afectadas. Omite los que no apliquen, repitan otro criterio, ya estén cubiertos por el prompt o las reglas vigentes, o requieran ampliar el alcance. Basa cada razón en el pedido y el contexto ya disponible; no consultes historial ni código solo para redactar la sugerencia. Si ningún criterio aportaría una diferencia concreta, continúa sin selector; si una ambigüedad impide cumplir el pedido, pregunta por esa decisión en lugar de mostrar opciones genéricas.
4. **Haz una sola pregunta de selección contextual.** Incluye en el texto de la pregunta hasta tres criterios con su etiqueta y una razón breve en lenguaje llano vinculada a la tarea. Ofrece estas opciones de selección única en el selector nativo (`AskUserQuestion` en Claude Code; selector de preguntas en Codex y OpenCode):
   - **Aplicar sugeridos** — Aplica: <etiquetas de los criterios mostrados, separadas por comas>.
   - **Ver catálogo** — Abre la lista completa de criterios.
   - **Seguir sin criterios** — Ejecuta el prompt base con sus restricciones y las reglas vigentes.

   En la pregunta y en las opciones, **no muestres nombres técnicos ni identificadores en inglés**: son internos y solo sirven para leer `references/<nombre>.md`. Explica cada razón en lenguaje llano; si un término técnico es inevitable, explícalo en la misma frase. Mantén cada razón en una o dos líneas. Si no hay selector nativo, muestra las mismas opciones en la conversación y acepta sus etiquetas como respuesta. Cuenta solo respuestas enviadas, nunca opciones preseleccionadas. Si el usuario cancela durante cualquier selección, termina la invocación sin ejecutar la tarea.
5. **Selección manual.** Muestra el catálogo agrupado con etiquetas y descripciones breves; añade el nombre técnico entre paréntesis junto a la etiqueta solo como referencia secundaria. En una sola pregunta, pide las etiquetas que el usuario quiera aplicar, separadas por comas, o acepta «Seguir sin criterios» o «Cancelar». Acepta también nombres técnicos si el usuario los conoce, pero no los exijas: la etiqueta es suficiente. Aplica solo los criterios indicados; si hay valores desconocidos, conserva los válidos y pide corregir u omitir los desconocidos. Nunca interpretes la respuesta de selección como un nuevo prompt base.

## Aplicación

1. Lee **solo** los archivos `references/<nombre>.md` correspondientes a criterios elegidos. Si no hay criterios elegidos, pasa directamente a la solicitud base sin leer referencias.
2. Compón conceptualmente el prompt base y las instrucciones elegidas, sin reescribir la intención ni duplicar exigencias equivalentes. Las reglas del arnés y del proyecto siguen vigentes. Si un criterio cambia el alcance o contradice lo pedido, no lo apliques en silencio: aclara la decisión antes de actuar. Ante un solapamiento que no cambie el objetivo, conserva el comportamiento existente y usa la interpretación más conservadora.
3. Si hay criterios elegidos, informa brevemente «Aplicaré: ...» con solo los elegidos, por su etiqueta y sin nombres técnicos. Ejecuta la solicitud con las herramientas y autorizaciones normales del arnés. En tareas de solo análisis no modifiques archivos. No ejecutes builds ni pruebas si las reglas del usuario o del proyecto exigen autorización previa.

## Catálogo

Usa el índice para sugerir criterios sin leer sus instrucciones completas. Muestra el catálogo completo solo para la selección manual o para corregir nombres desconocidos.

### Analysis

- **Ver qué se afecta** (`impact-analysis`): Revisa los efectos indirectos de un cambio que podría afectar varios flujos o módulos.
- **Ver dónde se usa** (`reuse-analysis`): Localiza otros lugares que lo usan si el cambio toca un elemento compartido.
- **Seguir el dato** (`traceability`): Traza el recorrido del dato si el cambio atraviesa varias capas.

### Safety

- **Proteger lo que funciona** (`regression-safety`): Identifica y reduce riesgos de regresión en flujos existentes que el cambio puede afectar.
- **Solo lo pedido** (`scope-guard`): Refuerza un límite funcional estricto cuando hay mejoras cercanas que podrían ampliar el cambio.

### Behavior

- **Cambio mínimo** (`minimal-change`): Mantiene localizada la implementación de un arreglo puntual.
- **No reorganizar código** (`no-refactor`): Excluye refactors ajenos al pedido cuando es fácil mezclar el cambio con una reorganización.
- **Todo lo demás igual** (`preserve-existing-behavior`): Conserva lo que otras partes esperan cuando se modifica un comportamiento compartido.

### UI/UX

- **Mismo estilo** (`design-consistency`): Reutiliza los componentes y el estilo de la app si se crean o modifican pantallas.
- **Usable por todos** (`accessibility`): Cuida teclado, foco, contraste y la estructura que entienden los lectores de pantalla si el cambio afecta contenido o controles visibles.
- **Carga y errores** (`ui-states`): Da retroalimentación pertinente si el flujo espera datos o acciones que pueden fallar.
- **Celular y PC** (`responsive-layout`): Adapta el diseño si cambia la distribución en pantallas con varios tamaños soportados.
- **Acabado profesional** (`ui-polish`): Cuida la jerarquía y el acabado si el pedido requiere crear o rediseñar una interfaz.
- **Cambios en vivo** (`reactive-ui`): Actualiza resultados al cambiar la entrada; sugiérelo solo cuando esté en discusión cómo o cuándo recalcular.
- **Título y botones fijos** (`fixed-layout`): Mantiene visibles título y acciones; sugiérelo solo cuando esté en discusión cómo se desplaza ese contenido.

## Extender el catálogo

Para añadir un augmenter, crea `references/<nuevo-nombre>.md` y agrega al grupo apropiado una línea con el formato `` **Etiqueta** (`nombre`): descripción ``. Usa una etiqueta de hasta cuatro palabras y una frase breve que indique qué aporta y cuándo es pertinente. Mantén idénticas la skill y sus referencias en Codex y OpenCode; Claude Code comparte la versión de OpenCode. Considera una skill aparte si el trabajo se solicita de forma independiente y tiene entradas, pasos y un entregable propios.
