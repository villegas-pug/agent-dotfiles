// Permisos por harness. Claude Code: `permissions`; OpenCode: `permission`; Codex: solo lectura. Módulo puro.
import { readJsoncMember, updateJsoncMember, tomlBlocks, tomlEntries, parseTomlValue } from "./cfg.js";

export const PERM_FILES = { cl: "claude/settings.json", oc: "opencode/opencode.jsonc", cx: "codex/config.toml" };
export const CL_LISTS = ["allow", "ask", "deny"];
export const CL_MODES = ["default", "acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"];
export const OC_ACTIONS = ["allow", "ask", "deny"];
export const CL_RULE = /^[A-Za-z][A-Za-z0-9_]*(\([^\r\n]*\))?$/;
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const strings = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string") : []);

/* ================= Claude Code ================= */

/** { allow[], ask[], deny[], defaultMode, skipDangerousPrompt } */
export function readClPerms(text) {
  const p = readJsoncMember(text, "permissions", {});
  const o = isObj(p) ? p : {};
  return {
    allow: strings(o.allow), ask: strings(o.ask), deny: strings(o.deny),
    defaultMode: typeof o.defaultMode === "string" ? o.defaultMode : "",
    skipDangerousPrompt: readJsoncMember(text, "skipDangerousModePermissionPrompt", false) === true,
  };
}

/** Texto nuevo con las listas y el modo; conserva el resto de claves de `permissions` (p. ej. additionalDirectories). */
export function writeClPerms(text, perms) {
  return updateJsoncMember(text ?? "", "permissions", (o) => {
    const next = { ...(isObj(o) ? o : {}) };
    for (const k of CL_LISTS) { if (perms[k]?.length) next[k] = perms[k]; else delete next[k]; }
    if (perms.defaultMode) next.defaultMode = perms.defaultMode; else delete next.defaultMode;
    return next;
  });
}

export function validateRule(rule) {
  const v = String(rule || "").trim();
  if (!v) return ["Escribe la regla."];
  return CL_RULE.test(v) && v.length <= 300 ? [] : ["La regla debe ser «Herramienta» o «Herramienta(patrón)», p. ej. Bash(npm run *)."];
}

/** Reglas que dan acceso a toda una herramienta o a todo (Bash, Bash(*), *). */
export const isBroadRule = (rule) => /^(\*|[A-Za-z][A-Za-z0-9_]*(\(\*?\))?)$/.test(String(rule).trim()) && !/^mcp__/.test(String(rule));

const bypasses = (p) => p.defaultMode === "bypassPermissions";

/** ¿Quita protección? Nuevas reglas en `allow` o pasar a bypassPermissions. */
export function clPermsCritical(before, after) {
  return after.allow.some((r) => !before.allow.includes(r)) || (bypasses(after) && !bypasses(before));
}

export function clPermsWarnings(before, after) {
  const w = [];
  for (const r of after.allow.filter((x) => !before.allow.includes(x))) if (isBroadRule(r)) w.push(`«${r}» permite sin preguntar todo lo de esa herramienta.`);
  if (bypasses(after) && !bypasses(before)) w.push("«bypassPermissions» desactiva las confirmaciones de Claude Code.");
  return w;
}

/* ================= OpenCode ================= */

/** Entradas planas de `permission`: [{ tool, pattern|null, action }]. Un texto suelto equivale a la herramienta «*». */
export function readOcPerms(text) {
  const p = readJsoncMember(text, "permission", {});
  if (typeof p === "string") return [{ tool: "*", pattern: null, action: p }];
  const out = [];
  for (const [tool, v] of Object.entries(isObj(p) ? p : {})) {
    if (typeof v === "string") out.push({ tool, pattern: null, action: v });
    else if (isObj(v)) for (const [pattern, action] of Object.entries(v)) if (typeof action === "string") out.push({ tool, pattern, action });
  }
  return out;
}

/** Fija (action) o quita (action null) una entrada. Lanza si `permission` es un texto suelto o si mezcla herramienta y patrones. */
export function writeOcPerm(text, { tool, pattern = null, action }) {
  if (typeof readJsoncMember(text, "permission", {}) === "string") throw new Error("«permission» es un valor de texto suelto: edítalo a mano.");
  return updateJsoncMember(text ?? "", "permission", (o) => {
    const next = { ...(isObj(o) ? o : {}) };
    const cur = next[tool];
    if (pattern === null) {
      if (isObj(cur)) throw new Error(`«${tool}» tiene reglas por patrón: edita o quita cada patrón.`);
      if (action) next[tool] = action; else delete next[tool];
    } else {
      const map = isObj(cur) ? { ...cur } : typeof cur === "string" ? { "*": cur } : {};
      if (action) map[pattern] = action; else delete map[pattern];
      if (Object.keys(map).length) next[tool] = map; else delete next[tool];
    }
    return next;
  });
}

export function validateOcPerm({ tool, pattern = null, action }) {
  const problems = [];
  if (!/^[A-Za-z_*][A-Za-z0-9_*.-]*$/.test(String(tool || "").trim())) problems.push("Escribe el nombre de la herramienta (p. ej. bash, edit, skill).");
  if (pattern !== null && (/[\r\n]/.test(pattern) || !String(pattern).trim())) problems.push("El patrón no puede estar vacío ni ocupar varias líneas.");
  if (!OC_ACTIONS.includes(action)) problems.push("La acción debe ser allow, ask o deny.");
  return problems;
}

/** Permitir sin preguntar toda una herramienta (o todo patrón) quita protección. */
export const ocPermCritical = (e) => e.action === "allow" && (e.pattern === null || e.pattern === "*");

/* ================= Codex (solo lectura) ================= */

/** [{ key, value }] de los escalares de aprobación y sandbox. No se editan: los valores admitidos los define Codex. */
export function readCxPerms(text) {
  const src = text ?? "";
  const out = [];
  for (const b of tomlBlocks(src)) {
    const where = b.path === null ? [] : b.path;
    if (where.length > 1 || (where.length === 1 && where[0] !== "windows")) continue;
    for (const { key, raw } of tomlEntries(src, b)) {
      if (!/^(approval|sandbox)|approvals_reviewer/.test(key)) continue;
      const v = parseTomlValue(raw);
      out.push({ key: where.length ? `${where[0]}.${key}` : key, value: v === undefined ? raw : String(v) });
    }
  }
  return out;
}
