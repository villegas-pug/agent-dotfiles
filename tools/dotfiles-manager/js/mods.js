// Mods de Claude Code: carpetas de claude/mods/ que claude/settings.json carga con env.CLAUDE_CODE_PLUGIN_DIRS.
// Módulo puro: el host se recibe por parámetro. install.ps1 autodescubre y enlaza cada mod en ~/.claude/mods/<n>.
import { join } from "./util.js";
import { updateJsoncMember, readJsoncMember } from "./cfg.js";

export const MODS_DIR = "claude/mods";
export const MOD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const DIRS_KEY = "CLAUDE_CODE_PLUGIN_DIRS";
const SEP = ";";

const slash = (p) => String(p).split("\\").join("/").replace(/\/+$/, "");
const tryJson = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };

/** Ruta con la que settings.json carga un mod. */
export const modDir = (name) => `~/.claude/mods/${name}`;

/** Nombre del mod al que apunta una ruta de CLAUDE_CODE_PLUGIN_DIRS, o null si no es de ~/.claude/mods. */
export function modNameOfDir(dir) {
  const m = slash(dir).match(/\/\.claude\/mods\/([^/]+)$/);
  return m ? m[1] : null;
}

export const parseDirs = (value) => String(value || "").split(SEP).map((s) => s.trim()).filter(Boolean);
export const formatDirs = (list) => list.join(SEP);

/** Mods del repo: [{ name, dir, version, description, modules[], hasManifest }] ordenados por carpeta. */
export async function scanMods(host, repo) {
  const root = join(repo, MODS_DIR);
  const out = [];
  for (const e of await host.list(root)) {
    if (!e.isDirectory || e.name.startsWith(".")) continue;
    const dir = join(root, e.name);
    const manifest = tryJson(await host.readText(join(dir, ".claude-plugin/plugin.json")));
    const hooks = tryJson(await host.readText(join(dir, "hooks/hooks.json")));
    out.push({
      name: e.name, dir, hasManifest: !!manifest,
      version: manifest?.version || "", description: manifest?.description || "",
      modules: Array.isArray(hooks?.modules) ? hooks.modules.map(String) : [],
    });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Valor actual de CLAUDE_CODE_PLUGIN_DIRS en el texto de settings.json (lista vacía si no existe). */
export function readModDirs(settingsText) {
  const env = readJsoncMember(settingsText, "env", {});
  return parseDirs(env && typeof env === "object" ? env[DIRS_KEY] : "");
}

/**
 * Filas del menú. `links`: filas de la auditoría de install.ps1 ({ state, source }).
 * `orphans`: rutas cargadas que no corresponden a ninguna carpeta del repo.
 */
export function modRows(mods, dirs, links = []) {
  const loaded = new Set(dirs.map(modNameOfDir).filter(Boolean));
  const linkOf = (name) => links.find((l) => l.source === `${MODS_DIR}/${name}`);
  const rows = mods.map((m) => {
    const link = linkOf(m.name);
    return { ...m, loaded: loaded.has(m.name), linkState: link ? link.state : null };
  });
  const known = new Set(mods.map((m) => m.name));
  const orphans = dirs.filter((d) => { const n = modNameOfDir(d); return !n || !known.has(n); });
  return { rows, orphans };
}

/** Texto nuevo de settings.json con el mod `name` cargado o no. Conserva el resto de `env` y de claves. */
export function setModLoaded(settingsText, name, on) {
  return updateJsoncMember(settingsText ?? "", "env", (env) => {
    const next = { ...(env && typeof env === "object" ? env : {}) };
    const dirs = parseDirs(next[DIRS_KEY]).filter((d) => modNameOfDir(d) !== name);
    if (on) dirs.push(modDir(name));
    if (dirs.length) next[DIRS_KEY] = formatDirs(dirs); else delete next[DIRS_KEY];
    return next;
  });
}

/** Mods cuyo estado merece atención: sin cargar o sin enlace (insignia del menú). */
export const modsPending = (rows) => rows.filter((r) => !r.loaded || (r.linkState && r.linkState !== "linked")).length;
