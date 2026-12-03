# Frameworks soportados

Tabla de detección para `start-dev-servers`. Evalúa las filas **en orden** dentro de cada carpeta y usa la primera que coincida. Para añadir un tipo de app, inserta una fila respetando la precedencia (lo más específico antes que lo genérico).

## Node / JavaScript

Marcadores sobre `package.json` (`dependencies` o `devDependencies`) y archivos de la carpeta.

| # | Framework | Marcador | Comando habitual | Puerto por defecto | Si el puerto está ocupado |
|---|---|---|---|---|---|
| 1 | Angular | `angular.json` o `@angular/core` | script `start`/`serve` (`ng serve`) | 4200 | Pregunta interactivamente; no lanzar |
| 2 | Next.js | `next` | script `dev` (`next dev`) | 3000 | Cambia de puerto solo; no lanzar |
| 3 | Nuxt | `nuxt` | script `dev` (`nuxt dev`) | 3000 | Puede cambiar de puerto; no lanzar |
| 4 | Remix / React Router | `@remix-run/dev` o `@react-router/dev` | script `dev` | 5173 | Vite: añadir `--strictPort` |
| 5 | Astro | `astro` | script `dev` | 4321 | Cambia de puerto solo; no lanzar |
| 6 | SvelteKit | `@sveltejs/kit` | script `dev` | 5173 | Vite: añadir `--strictPort` |
| 7 | NestJS | `@nestjs/core` | script `start:dev` | 3000 (`PORT` o `main.ts`) | Falla con `EADDRINUSE` |
| 8 | Vite (React, Vue, Svelte, vanilla) | `vite` | script `dev` | 5173 | Añadir `--strictPort` |
| 9 | Vue CLI | `@vue/cli-service` | script `serve` | 8080 | Cambia de puerto solo; no lanzar |
| 10 | Create React App | `react-scripts` | script `start` | 3000 | Pregunta interactivamente; no lanzar |
| 11 | Express / Fastify / Koa / Hono | `express`, `fastify`, `koa` o `hono` | script `dev`/`start` | `PORT` o el puerto del código | Falla con `EADDRINUSE` |
| 12 | Node genérico | `package.json` con script `dev`/`start` | script `dev`/`start` | Desconocido: preguntar | — |

**Argumentos extra**: con `npm` van tras `--` (`npm run dev -- --strictPort`); con `pnpm`, `yarn` y `bun` se añaden directamente.

## Java / JVM

| # | Framework | Marcador | Comando (Windows) | Puerto por defecto | Si el puerto está ocupado |
|---|---|---|---|---|---|
| 13 | Spring Boot (Maven) | `pom.xml` con `spring-boot` | `.\mvnw.cmd spring-boot:run` (o `mvn`) | 8080 (`server.port`) | Falla al arrancar |
| 14 | Spring Boot (Gradle) | `build.gradle*` con `org.springframework.boot` | `.\gradlew.bat bootRun` (o `gradle`) | 8080 (`server.port`) | Falla al arrancar |
| 15 | Quarkus | `pom.xml`/`build.gradle*` con `quarkus` | `.\mvnw.cmd quarkus:dev` / `.\gradlew.bat quarkusDev` | 8080 (`quarkus.http.port`) | Falla al arrancar |

Para Spring Boot, el perfil `dev` (`application-dev.*`) solo se activa si el proyecto lo configura; no añadas perfiles por iniciativa propia.

## Otros

| # | Framework | Marcador | Comando | Puerto por defecto | Si el puerto está ocupado |
|---|---|---|---|---|---|
| 16 | .NET (ASP.NET Core) | `*.csproj` con `Microsoft.NET.Sdk.Web` | `dotnet watch run` | `Properties/launchSettings.json` → `applicationUrl` | Falla al arrancar |
| 17 | Django | `manage.py` | `python manage.py runserver` | 8000 | Falla al arrancar |
| 18 | FastAPI | `fastapi` en `requirements*.txt`/`pyproject.toml` | `uvicorn <modulo>:app --reload` (preguntar módulo si no es evidente) | 8000 | Falla al arrancar |
| 19 | Flask | `flask` en `requirements*.txt`/`pyproject.toml` | `flask run --debug` | 5000 | Falla al arrancar |

En Python usa el entorno virtual del proyecto (`.venv\Scripts\python.exe`) si existe. Si no hay entorno ni dependencias instaladas, informa y pregunta.

## Notas

- **«No lanzar»**: estos CLIs no garantizan fallar con el puerto ocupado. La verificación previa de `SKILL.md` es la única garantía de no duplicar la app ni moverla de puerto.
- Si una carpeta coincide con varias filas de secciones distintas (por ejemplo, un `pom.xml` que empaqueta un frontend), lista la app una sola vez con la fila más específica y menciona la alternativa.
