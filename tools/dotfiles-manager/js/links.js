// Enlaces de la máquina: envuelve install.ps1 sin reimplementar su mapeo.
import { join, norm } from "./util.js";

export const LINK_LABEL = {
  linked: "enlazado",
  missing: "sin enlace",
  real: "ruta real, no enlace",
  "other-link": "enlace a otra ruta",
  aviso: "aviso",
};

export function linkSeverity(state) {
  if (state === "linked") return "ok";
  if (state === "missing") return "bad";
  return "warn";
}

export function parseDoctor(out) {
  const rows = [];
  for (const raw of String(out).split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^OK (.+?) -> (.+)$/))) rows.push({ state: "linked", target: norm(m[1]), source: m[2] });
    else if ((m = line.match(/^WARN (.+?) \(([\w-]+); origen esperado: (.+)\)$/))) rows.push({ state: m[2], target: norm(m[1]), source: m[3] });
    else if ((m = line.match(/^WARN (.+?) \((.+)\)$/))) rows.push({ state: "aviso", target: norm(m[1]), source: null, note: m[2] });
  }
  return rows;
}

/** Filas de la auditoría que pertenecen al perfil y al tema de PowerShell (origen bajo `powershell/`). Pura. */
export const psLinkRows = (rows) => (rows || []).filter((r) => r.source && r.source.startsWith("powershell/"));

const VERBS = {
  "would-link": "enlazar", "would-replace": "reemplazar", "would-unlink": "quitar enlace", "would-materialize": "materializar como copia",
  linked: "enlazado", unlinked: "enlace quitado", materialized: "materializado", OK: "ya enlazado", skip: "omitido",
};

/** Líneas de -DryRun o de una instalación real: { verb, label, target, detail }. */
export function parseActionOutput(out) {
  const lines = [];
  for (const raw of String(out).split(/\r?\n/)) {
    const m = raw.trim().match(/^(would-link|would-replace|would-unlink|would-materialize|linked|unlinked|materialized|OK|skip) (.+?)(?: \((.*)\))?(?: -> .+)?$/);
    if (m) lines.push({ verb: m[1], label: VERBS[m[1]], target: norm(m[2]), detail: m[3] || "" });
  }
  return lines;
}

// Orígenes del mapeo que la app no gestiona (p. ej. rutas de AppData que Windows le impide modificar): se pasan a install.ps1 con -Skip.
let skipSources = [];
let skipSupported = false; // el install.ps1 del clon declara -Skip (un clon antiguo fallaría con un parámetro desconocido)
export const setSkipSupported = (on) => { skipSupported = !!on; };
/** Quita de la auditoría los destinos que la app no gestiona, tanto si install.ps1 los omite como si es una versión sin -Skip. */
export const withoutSkipped = (rows) => rows.filter((r) => !skipSources.includes(r.source));
export const setSkip = (list) => { skipSources = [...new Set((list || []).filter((s) => /^[A-Za-z0-9_./-]+$/.test(s)))]; };
export const getSkip = () => [...skipSources];
/**
 * Orígenes del mapeo cuyo destino (bajo AppData) cita el error de «punto de montaje»: son los que la app no puede modificar.
 * Se deducen de las filas de auditoría; si el error no cita ninguno conocido, devuelve []. Pura.
 */
export function appDataSourcesIn(text, rows) {
  const t = norm(text).toLowerCase();
  if (!/(punto de montaje|mount point)/i.test(t) || !/appdata/i.test(t)) return [];
  const found = (rows || []).filter((r) => r.source && /\/AppData\//i.test(r.target) && t.includes(r.target.toLowerCase())).map((r) => r.source);
  return [...new Set(found)];
}

/** Nombre corto de un origen para botones y avisos: «herdr», «jandedobbeleer.omp.json». */
export const sourceLabel = (source) => (/^herdr\//.test(source) ? "herdr" : String(source).split("/").pop());

export const pwshArgs = (repo, flags = []) => ["-NoProfile", "-File", join(repo, "install.ps1"), ...flags, ...(skipSources.length && skipSupported ? ["-Skip", skipSources.join(",")] : [])];

/** ¿Es una operación de install.ps1? Se ejecuta en un proceso independiente de la app cuando el host lo permite. */
export const isInstallOp = (op) => op?.file === "pwsh" && (op.args || []).some((a) => /install\.ps1$/.test(String(a)));

/** Ejecuta install.ps1 fuera del proceso de la app si es posible (Windows puede impedirle tocar AppData) y, si no, dentro. */
export async function runInstall(host, repo, flags, { timeout = 60000 } = {}) {
  const args = pwshArgs(repo, flags);
  if (host.execOutside) {
    const r = await host.execOutside("pwsh", args, { cwd: repo, timeout });
    if (!r.unavailable) return r;
  }
  return host.exec("pwsh", args, { cwd: repo, timeout });
}

export function explainInstallError(text) {
  const t = String(text);
  if (/Developer Mode/i.test(t)) {
    return "Windows necesita el Modo de desarrollador para crear enlaces simbólicos. Actívalo en Configuración > Sistema > Para programadores y vuelve a intentarlo.";
  }
  if (/Falta en el clon/i.test(t)) return `${t.trim()}. El clon está incompleto: trae los cambios de GitHub o restaura el archivo.`;
  if (/ENOENT|not recognized|no se reconoce|not found/i.test(t)) return "No encuentro pwsh. Instala PowerShell 7 y asegúrate de que esté en el PATH.";
  return t.trim();
}

/** `recheck`: reconfirma en un proceso independiente las filas de AppData dudosas (más lento; no se usa al iniciar). */
export async function doctor(host, repo, { recheck = false } = {}) {
  setSkipSupported(/[$]Skip\b/.test((await host.readText(join(repo, "install.ps1")).catch(() => "")) || ""));
  const r = await host.exec("pwsh", pwshArgs(repo, ["-Doctor"]), { cwd: repo, timeout: 60000 });
  if (r.code !== 0) throw new Error(explainInstallError(r.err || r.out || `pwsh terminó con código ${r.code}`));
  let rows = parseDoctor(r.out);
  // Desde la app, las rutas de AppData pueden verse mal (Windows las virtualiza): se reconfirman en un proceso independiente.
  const doubtful = (x) => x.state !== "linked" && /\/AppData\//i.test(x.target);
  if (recheck && host.execOutside && rows.some(doubtful)) {
    const o = await host.execOutside("pwsh", pwshArgs(repo, ["-Doctor"]), { cwd: repo, timeout: 20000 }).catch(() => null);
    if (o && !o.unavailable && o.code === 0) {
      const real = new Map(parseDoctor(o.out).map((x) => [x.target, x]));
      rows = rows.map((x) => (doubtful(x) && real.has(x.target) ? real.get(x.target) : x));
    }
  }
  return { rows: withoutSkipped(rows), raw: r.out.trim() };
}

export async function dryRun(host, repo, { uninstall = false } = {}) {
  const flags = uninstall ? ["-Uninstall", "-DryRun"] : ["-DryRun"];
  const r = await runInstall(host, repo, flags);
  if (r.code !== 0) throw new Error(explainInstallError(r.err || r.out));
  return { lines: parseActionOutput(r.out), raw: r.out.trim() };
}
