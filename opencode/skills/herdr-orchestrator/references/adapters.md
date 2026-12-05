# Adding a harness

1. Confirma con `herdr agent` que la instalación anuncia el tipo y el ejecutable canónico. Esta skill usa `herdr agent start`; los arneses disponibles solo de modo headless no se incluyen.
2. Añade `scripts/adapters_local/<name>.py` con un objeto `ADAPTER` que derive de `Adapter` en `scripts/adapters.py`. Este directorio contiene código ejecutable de confianza, igual que la propia skill. El registro carga el adaptador sin editar el núcleo.
3. Declara `kind`, `command` y, si procede, `native_picker`. En `permission_choices(help_text)` deriva las opciones de la ayuda del CLI; en `catalog(report, cwd)` devuelve datos acotados de autenticación, modelos, variantes y agentes para la ubicación. Mantén `unknown` si no hay evidencia. No devuelvas salidas crudas ni leas almacenes de claves.
4. `configure(spec, report, selected)` devuelve un `Launch` con argumentos nativos y, si hacen falta, checkpoints. Rechaza combinaciones incompatibles. `prepare(spec, launch, cwd)` solo se invoca después de confirmar y puede crear una sesión nativa identificable, cuyo ID devuelve. `verify(spec, launch, cwd, native_id)` se invoca antes de entregar el encargo; comprueba identidad y configuración efectiva. Si el adaptador no puede garantizar solo lectura, conserva `strict_read_only = False`.
5. Si existe una API de respuestas, implementa `response(cwd, native_id, marker)` para devolver solo texto del turno correlacionado. Si no hay una asociación fiable, devuelve `None`: el orquestador usará la salida de Herdr.
6. Añade pruebas de entradas válidas e inválidas y cubre la sesión real en un Herdr aislado. Documenta diferencias en [la matriz](../README.md#compatibility). No deduzcas permisos por el nombre del modo.

```python
from adapters import Adapter


class Example(Adapter):
    kind = "example"
    command = "example"


ADAPTER = Example()
```
