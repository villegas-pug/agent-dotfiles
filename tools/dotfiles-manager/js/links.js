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

export const pwshArgs = (repo, flags = []) => ["-NoProfile", "-File", join(repo, "install.ps1"), ...flags];

export function explainInstallError(text) {
  const t = String(text);
  if (/Developer Mode/i.test(t)) {
    return "Windows necesita el Modo de desarrollador para crear enlaces simbólicos. Actívalo en Configuración > Sistema > Para programadores y vuelve a intentarlo.";
  }
  if (/Falta en el clon/i.test(t)) return `${t.trim()}. El clon está incompleto: trae los cambios de GitHub o restaura el archivo.`;
  if (/ENOENT|not recognized|no se reconoce|not found/i.test(t)) return "No encuentro pwsh. Instala PowerShell 7 y asegúrate de que esté en el PATH.";
  return t.trim();
}

export async function doctor(host, repo) {
  const r = await host.exec("pwsh", pwshArgs(repo, ["-Doctor"]), { cwd: repo, timeout: 60000 });
  if (r.code !== 0) throw new Error(explainInstallError(r.err || r.out || `pwsh terminó con código ${r.code}`));
  return { rows: parseDoctor(r.out), raw: r.out.trim() };
}

export async function dryRun(host, repo, { uninstall = false } = {}) {
  const flags = uninstall ? ["-Uninstall", "-DryRun"] : ["-DryRun"];
  const r = await host.exec("pwsh", pwshArgs(repo, flags), { cwd: repo, timeout: 60000 });
  if (r.code !== 0) throw new Error(explainInstallError(r.err || r.out));
  return { lines: parseActionOutput(r.out), raw: r.out.trim() };
}
