---
name: prompt-augmenter
description: Enriquece una solicitud base con uno o varios augmenters elegidos por el usuario y ejecuta la solicitud resultante. Usar cuando se invoque prompt-augmenter o se pida seleccionar criterios reutilizables antes de realizar una tarea.
---

# Prompt Augmenter

El prompt base es siempre la intención principal. Los augmenters solo agregan criterios para cumplirla; no agregan funcionalidades ni sustituyen el objetivo. Las reglas y el flujo de selección son los mismos en Codex, OpenCode y Claude Code; solo cambia la herramienta de selección de cada arnés.

## Catálogo para seleccionar

Cada grupo tiene un nombre técnico (encabezado), un `header` corto y una pregunta en lenguaje llano; al usuario solo se le muestran el `header` y la pregunta. Cada augmenter se muestra con su etiqueta y descripción, y su nombre técnico entre paréntesis. Este índice **no contiene las instrucciones completas**: están en `references/<nombre>.md` y se leen únicamente después de la selección.

### Analysis

- Header: `Revisar`
- Pregunta: ¿Quieres que el agente **revise primero qué puede afectar** el cambio? Útil si no sabes qué podría romperse.

- `impact-analysis` — **Ver qué se afecta**: Antes de cambiar, lista qué pantallas o funciones podrían cambiar también.
- `reuse-analysis` — **Ver dónde se usa**: Busca otros lugares que usan lo mismo, para no romperlos.
- `traceability` — **Seguir el dato**: Revisa el camino del dato: pantalla → servidor → base de datos, y de vuelta.

### Safety

- Header: `Proteger`
- Pregunta: ¿Quieres que **cuide lo que ya funciona** y no haga nada que no pediste?

- `regression-safety` — **Proteger lo que funciona**: Revisa el código y propone pruebas para que lo de antes siga igual; no las ejecuta sin tu permiso.
- `scope-guard` — **Solo lo pedido**: No agrega extras; si ve mejoras, te las comenta sin hacerlas.

### Behavior

- Header: `Cambio chico`
- Pregunta: ¿Quieres que **toque solo lo imprescindible** y deje el resto del código igual? Útil para arreglos puntuales.

- `minimal-change` — **Cambio mínimo**: Resuelve con el cambio más pequeño posible.
- `no-refactor` — **No reorganizar código**: No reescribe ni ordena código ajeno a tu pedido.
- `preserve-existing-behavior` — **Todo lo demás igual**: Lo que no pediste cambiar sigue funcionando exactamente igual.

### UI/UX

- Header: `Pantallas`
- Pregunta: ¿Tu pedido crea o cambia **pantallas, formularios o ventanas**? Elige cómo cuidarlas.

- `design-consistency` — **Mismo estilo**: Usa los mismos colores, botones y estilos que el resto de tu app.
- `accessibility` — **Usable por todos**: Se puede usar solo con teclado o con lector de pantalla, y los textos se leen bien.
- `ui-states` — **Carga y errores**: Muestra qué pasa mientras carga, si no hay datos, si falla o si salió bien.
- `responsive-layout` — **Celular y PC**: Se ve bien en celular, tablet y computadora, sin cortes.
- `ui-polish` — **Acabado profesional**: Entrega la pantalla terminada y prolija, no una versión básica.
- `reactive-ui` — **Cambios en vivo**: Los resultados se actualizan al instante mientras el usuario responde, sin botón «calcular».
- `fixed-layout` — **Título y botones fijos**: El título y los botones siempre visibles; solo se desplaza el contenido del medio.

## Flujo obligatorio

1. Admite **uno o varios** nombres técnicos de cualquier grupo. Si el usuario ya los indicó, omite el selector y consérvalos sin pedir confirmación. Si no indicó ninguno, usa el selector nativo del arnés (`AskUserQuestion` en Claude Code; el selector de preguntas en Codex y OpenCode) así:
   - **Grupos**: haz las cuatro preguntas de grupo, de selección única, en una sola llamada si el selector lo admite (si no, en llamadas consecutivas). Cada una ofrece:
     - **No usar** — «Sigue sin este grupo.»
     - **Sí, todos** — «Aplica: <etiquetas del grupo separadas por comas>.»
     - **Elegir cuáles** — «Te pregunto uno por uno.»
   - **Elegir cuáles**: solo para esos grupos, haz una pregunta por augmenter (su etiqueta como título y su descripción como texto) con las opciones **Sí, aplicar** y **No aplicar**, agrupando tantas preguntas por llamada como admita el selector (4 en `AskUserQuestion`). Si un grupo queda sin ninguno, cuenta como **No usar**.
   - Si al terminar no hay ningún augmenter, ofrece **Volver a elegir** (repite las preguntas de grupo) o **Cancelar**.
   - **Texto libre** (la opción «Other» o una respuesta escrita): acéptalo si coincide con nombres técnicos o etiquetas de ese grupo; si no, repite solo esa pregunta. Nunca lo tomes como prompt base.
   - Cuenta solo respuestas enviadas, nunca opciones preseleccionadas por la interfaz. Si el usuario cancela el selector, termina sin aplicar augmenters. No infieras augmenters adicionales.
   - Si no hay selector nativo, haz las mismas preguntas en la conversación y acepta las palabras de cada opción como respuesta; no uses listas numeradas.
2. Obtén el prompt base de los argumentos de la invocación o del mensaje explícito del usuario. Si no existe o no queda claro qué parte es la solicitud, pídelo y espera la respuesta. No inventes ni ejecutes un prompt provisional.
3. **Lee solo** los archivos `references/<nombre>.md` correspondientes a los nombres elegidos y existentes. No leas otros archivos de `references/`, aunque parezcan relacionados. Si hay un nombre desconocido, muéstrale el catálogo para corregirlo; no sustituyas nombres automáticamente.
4. Compón conceptualmente el prompt base y las instrucciones seleccionadas, sin reescribir ni alterar la intención original. Evita duplicar exigencias equivalentes si hay solapamiento. Ante un conflicto, respeta la intención explícita, luego la seguridad y la preservación de comportamiento y finalmente la interpretación más conservadora. Si la combinación sigue siendo contradictoria, pide aclaración antes de actuar.
5. Informa brevemente «Aplicaré: ...» con **solo** los elegidos, en la forma etiqueta (`nombre`); después ejecuta la solicitud enriquecida con las herramientas y autorizaciones normales del arnés. No te detengas tras mostrar un prompt reformulado. En tareas de solo análisis no modifiques archivos. No ejecutes builds ni pruebas si las reglas del usuario o del proyecto exigen autorización previa.

## Extender el catálogo

Para añadir un augmenter, crea `references/<nuevo-nombre>.md` con sus instrucciones complementarias y añade una línea con el formato `` `nombre` — **Etiqueta**: descripción `` en el grupo apropiado de este índice. La etiqueta tiene cuatro palabras o menos (cabe en una opción del selector) y la descripción es una frase en lenguaje llano que dice el resultado concreto; si un término técnico es inevitable, explícalo. Un `header` de grupo tiene 12 caracteres o menos. Mantén idénticas la skill y sus referencias en Codex y OpenCode; Claude Code comparte directamente la versión de OpenCode. Si un augmenter necesita herramientas, fases propias o entradas/salidas independientes, considera una skill aparte.
