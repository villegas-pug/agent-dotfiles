// Plugins de los tres harness: lectura, escritura quirúrgica y validación. Módulo puro (sin DOM ni disco).
// No son portables entre harness (formatos distintos): cada uno se gestiona por separado.
import {
  readJsoncMember, updateJsoncMember, tomlBlocks, tomlEntries, parseTomlValue, tomlKey, tomlValue, setTomlTables,
} from "./cfg.js";

export const PLUGIN_FILES = { oc: "opencode/opencode.jsonc", cx: "codex/config.toml", cl: "claude/settings.json" };
export const PLUGIN_HARNESS = ["cl", "cx", "oc"];
export const PLUGIN_ID = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$/;
export const NPM_SPEC = /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+(@[A-Za-z0-9._~^*<>=|+-]+)?$/;
export const GITHUB_REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
// Mercados de Codex cuyos plugins escribe la propia app de Codex: se muestran, pero no se tocan.
const CX_MANAGED = /@(openai-bundled|openai-primary-runtime)$/;

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

/* ================= lectura ================= */

/** Mapa id → { id, enabled, managed, extra }. `extra` conserva lo que no se interpreta al reescribir. */
export function readPlugins(h, text) {
  const out = new Map();
  if (h === "cl") {
    const obj = readJsoncMember(text, "enabledPlugins", {});
    for (const [id, v] of Object.entries(isObj(obj) ? obj : {})) out.set(id, { id, enabled: v !== false, managed: false, extra: null });
  } else if (h === "oc") {
    const list = readJsoncMember(text, "plugin", []);
    for (const item of Array.isArray(list) ? list : []) {
      const id = typeof item === "string" ? item : Array.isArray(item) && typeof item[0] === "string" ? item[0] : null;
      if (id) out.set(id, { id, enabled: true, managed: false, extra: typeof item === "string" ? null : item });
    }
  } else {
    for (const b of tomlBlocks(text ?? "").filter((x) => x.path && x.path[0] === "plugins" && x.path.length === 2)) {
      const id = b.path[1];
      const entries = tomlEntries(text, b);
      const en = entries.find((e) => e.key === "enabled");
      out.set(id, { id, enabled: en ? parseTomlValue(en.raw) !== false : true, managed: CX_MANAGED.test(id), extra: entries.filter((e) => e.key !== "enabled") });
    }
  }
  return out;
}

/** Mercados de Claude Code: Map nombre → { name, repo, editable }. Solo los de origen `github` son editables. */
export function readMarketplaces(text) {
  const out = new Map();
  const obj = readJsoncMember(text, "extraKnownMarketplaces", {});
  for (const [name, v] of Object.entries(isObj(obj) ? obj : {})) {
    const src = isObj(v?.source) ? v.source : {};
    out.set(name, { name, repo: src.source === "github" ? String(src.repo || "") : "", editable: src.source === "github" });
  }
  return out;
}

/* ================= escritura ================= */

/** Texto nuevo con el plugin `id` fijado a `plugin` ({ enabled }); null lo elimina. Lanza si el archivo no se puede leer. */
export function writePlugin(h, text, id, plugin) {
  const src = text ?? "";
  if (h === "cl") {
    return updateJsoncMember(src, "enabledPlugins", (o) => {
      const next = { ...(isObj(o) ? o : {}) };
      if (plugin) next[id] = plugin.enabled; else delete next[id];
      return next;
    });
  }
  if (h === "oc") {
    return updateJsoncMember(src, "plugin", (list) => {
      const rest = (Array.isArray(list) ? list : []).filter((item) => (Array.isArray(item) ? item[0] : item) !== id);
      if (!plugin) return rest;
      const old = (Array.isArray(list) ? list : []).find((item) => Array.isArray(item) && item[0] === id);
      return [...rest, old || id];
    }, []);
  }
  const prev = readPlugins("cx", src).get(id);
  const lines = [`[plugins.${tomlKey(id)}]`, `enabled = ${tomlValue(plugin?.enabled !== false)}`, ...(prev?.extra || []).map((e) => `${tomlKey(e.key)} = ${e.raw}`)];
  return setTomlTables(src, ["plugins", id], plugin ? lines.join("\n") : null);
}

/** Añade, cambia o quita (repo null) un mercado `github` de Claude Code. */
export function writeMarketplace(text, name, repo) {
  return updateJsoncMember(text ?? "", "extraKnownMarketplaces", (o) => {
    const next = { ...(isObj(o) ? o : {}) };
    if (repo) next[name] = { source: { source: "github", repo } }; else delete next[name];
    return next;
  });
}

/* ================= validación y comparación ================= */

export function validatePlugin(h, id) {
  const v = String(id || "").trim();
  if (!v) return ["Escribe el identificador del plugin."];
  if (h === "oc") return NPM_SPEC.test(v) ? [] : ["Debe ser un paquete npm válido (p. ej. @ámbito/nombre@latest)."];
  return PLUGIN_ID.test(v) ? [] : ["Debe tener la forma «plugin@mercado» (letras, números, punto, guion)."];
}

export function validateMarketplace(name, repo) {
  const problems = [];
  if (!/^[A-Za-z0-9._-]+$/.test(String(name || "").trim())) problems.push("El nombre del mercado solo admite letras, números, punto y guion.");
  if (!GITHUB_REPO.test(String(repo || "").trim())) problems.push("El repositorio debe ser «propietario/nombre» de GitHub.");
  return problems;
}

/** Plugins de este equipo que el repo no tiene o tiene distintos (los gestionados por la app de Codex no cuentan). */
export function pluginDiff(repoMap, machineMap) {
  const out = [];
  for (const [id, p] of machineMap) {
    if (p.managed) continue;
    const r = repoMap.get(id);
    if (!r) out.push({ id, plugin: p, state: "new" });
    else if (r.enabled !== p.enabled) out.push({ id, plugin: p, state: "different" });
  }
  return out;
}

/** Avisos al guardar un plugin en un harness. */
export function pluginWarnings(h, id) {
  if (h === "cl") return ["Claude Code instala el plugin la próxima vez que se abre; la app no lo instala."];
  if (h === "cx" && CX_MANAGED.test(id)) return ["Este plugin lo gestiona la propia app de Codex y puede reescribirlo."];
  return [];
}

