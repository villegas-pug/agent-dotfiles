// Dependencias de PowerShell de la máquina: oh-my-posh (winget) y los módulos de powershell/modules.json (PSGallery).
// Solo lectura aquí; instalar es un plan (plans.js → planDeps) que el usuario confirma.
import { join } from "./util.js";

export const MODULES_JSON = "powershell/modules.json";
/** Lo que modules.json no lista: oh-my-posh se instala con winget y no tiene versión exigida. */
export const OH_MY_POSH = { kind: "winget", name: "oh-my-posh", id: "JanDeDobbeleer.OhMyPosh" };

export const DEP_LABEL = { ok: "instalado", missing: "falta", "version-mismatch": "otra versión" };
export const depSeverity = (state) => (state === "ok" ? "ok" : state === "missing" ? "bad" : "warn");

// Lista blanca: estos valores acaban dentro de un comando de PowerShell, así que nada fuera de ella llega a construirse.
const NAME_RE = /^[A-Za-z0-9._-]+$/;
const VERSION_RE = /^\d+(\.\d+){1,3}$/;
const validModule = (m) => typeof m?.name === "string" && typeof m?.version === "string" && NAME_RE.test(m.name) && VERSION_RE.test(m.version);

/** Módulos válidos de modules.json y avisos de lo descartado. Pura. */
export function parseModules(text) {
  let list;
  try { list = JSON.parse(text); } catch { return { mods: [], warnings: [`${MODULES_JSON} no es un JSON válido.`] }; }
  if (!Array.isArray(list)) return { mods: [], warnings: [`${MODULES_JSON} debe ser una lista de { name, version }.`] };
  const mods = [];
  const warnings = [];
  for (const m of list) {
    if (validModule(m)) mods.push({ kind: "module", name: m.name, version: m.version });
    else warnings.push(`Módulo ignorado en ${MODULES_JSON} (nombre o versión no válidos): ${JSON.stringify(m)}`);
  }
  return { mods, warnings };
}

/** Estado de una dependencia a partir de las versiones encontradas. Pura. */
export function depState(dep, found) {
  const versions = [].concat(found ?? []).map(String).filter(Boolean);
  if (!versions.length) return "missing";
  if (dep.kind === "winget") return "ok";
  return versions.includes(dep.version) ? "ok" : "version-mismatch";
}

/** Script de comprobación (solo lectura). Los nombres ya pasaron por parseModules. */
export function depsCheckScript(mods) {
  const names = mods.map((m) => `'${m.name}'`).join(",");
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    `$mods=@(${names}); $out=@{}`,
    "foreach($n in $mods){ $out[$n]=@(Get-Module -ListAvailable -Name $n | ForEach-Object { $_.Version.ToString() }) }",
    // Tras un winget install el PATH de la app puede no estar al día: se mira también la ruta habitual por usuario.
    "$c=Get-Command oh-my-posh -ErrorAction SilentlyContinue; $p=if($c){$c.Source}else{Join-Path $env:LOCALAPPDATA 'Programs/oh-my-posh/bin/oh-my-posh.exe'}",
    "$omp=@(); if($p -and (Test-Path -LiteralPath $p)){ $omp=@(& $p --version) }",
    "[pscustomobject]@{ modules=$out; omp=$omp } | ConvertTo-Json -Compress -Depth 4",
  ].join("; ");
}

/** Une la salida del script con la lista de dependencias: [{ kind, name, version?, id?, found, state }]. Pura. */
export function parseDepsReport(out, mods) {
  const line = String(out).split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("{")).pop();
  if (!line) throw new Error("La comprobación de dependencias no devolvió datos.");
  const data = JSON.parse(line);
  const deps = [OH_MY_POSH, ...mods];
  return deps.map((d) => {
    const found = [].concat((d.kind === "winget" ? data.omp : data.modules?.[d.name]) ?? []).filter((v) => v != null && v !== "").map(String);
    return { ...d, found, state: depState(d, found) };
  });
}

/** Comando de instalación de una dependencia; vuelve a validar porque lo ejecuta PowerShell. */
export function depCommand(d) {
  if (d.kind === "winget") {
    if (d.id !== OH_MY_POSH.id) throw new Error(`Paquete de winget no permitido: ${d.id}`);
    // Los acuerdos se aceptan por la línea de comandos: sin consola interactiva, winget se quedaría esperando.
    return `winget install ${d.id} -s winget --accept-source-agreements --accept-package-agreements`;
  }
  if (!validModule(d)) throw new Error(`Módulo no válido: ${d.name} ${d.version}`);
  return `Install-Module ${d.name} -RequiredVersion ${d.version} -Scope CurrentUser -Force`;
}

/** Errores típicos de winget y PSGallery con la alternativa manual. */
export function explainDepsError(text) {
  const t = String(text).trim();
  if (/0x80072eff|0x80072ee7|0x80072efd|0x80072f8f|SSL|TLS|unable to connect|no se puede conectar|WebException/i.test(t)) {
    return `${t}\n\nNo hay conexión segura con winget o con PSGallery (TLS bloqueado o proxy). Alternativa manual: descarga el instalador desde el navegador (oh-my-posh: archivo .msix de https://github.com/JanDeDobbeleer/oh-my-posh/releases; módulos: Save-Module desde otra red o copia la carpeta del módulo a Documents\\PowerShell\\Modules) e instálalo a mano.`;
  }
  if (/winget.*(not recognized|no se reconoce|ENOENT)|(not recognized|no se reconoce).*winget/i.test(t)) {
    return `${t}\n\nwinget no está disponible. Instala «Instalador de aplicación» desde Microsoft Store o descarga su .msix (https://aka.ms/getwinget) desde el navegador y vuelve a intentarlo.`;
  }
  if (/No match was found|No se encontr[oó] ninguna coincidencia/i.test(t)) {
    return `${t}\n\nPSGallery no devolvió ese módulo o versión. Revisa powershell/modules.json y que PSGallery sea accesible (Get-PSRepository).`;
  }
  return t;
}

/** Lee modules.json y comprueba cada dependencia en un único proceso de pwsh. */
export async function checkDeps(host, repo) {
  const text = await host.readText(join(repo, MODULES_JSON));
  const { mods, warnings } = text == null ? { mods: [], warnings: [`Falta ${MODULES_JSON} en el clon.`] } : parseModules(text);
  const r = await host.exec("pwsh", ["-NoProfile", "-Command", depsCheckScript(mods)], { timeout: 60000 });
  if (r.code !== 0) throw new Error(explainDepsError(r.err || r.out || `pwsh terminó con código ${r.code}`));
  return { items: parseDepsReport(r.out, mods), warnings };
}
