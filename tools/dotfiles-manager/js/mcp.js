// Servidores MCP de los tres harness: lectura a un modelo neutro, escritura al formato nativo y comparación. Módulo puro.
// Los MCP viven en el archivo nativo de cada harness dentro del repo (los enlaza install.ps1); no hay manifiesto propio.
import {
  parseJsonc, jsoncMember, setJsoncMember, hasJsoncComments,
  tomlBlocks, tomlEntries, parseTomlValue, tomlKey, tomlValue, setTomlTables,
} from "./cfg.js";

export const MCP_FILES = { oc: "opencode/opencode.jsonc", cx: "codex/config.toml", cl: "claude/claude.json" };
export const MCP_HARNESS = ["oc", "cx", "cl"];
export const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Modelo neutro: { name, type: "stdio"|"http", command, args[], env{}, url, headers{}, enabled, extra }.
 * `extra` guarda lo propio del harness de origen (no se traduce) para conservarlo al reescribir ese mismo harness.
 * Las variables se normalizan a `${VAR}` al leer y se traducen al escribir (OpenCode usa `{env:VAR}`).
 */
const VAR_OC = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
const VAR_NEUTRAL = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const fromOc = (s) => (typeof s === "string" ? s.replace(VAR_OC, "${$1}") : s);
const toOc = (s) => (typeof s === "string" ? s.replace(VAR_NEUTRAL, "{env:$1}") : s);
const mapVals = (obj, fn) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, fn(v)]));
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

const blank = (name) => ({ name, type: "stdio", command: "", args: [], env: {}, url: "", headers: {}, enabled: true, extra: null });

/* ================= lectura ================= */

function readOc(text) {
  const out = new Map();
  const obj = parseJsonc(text);
  for (const [name, v] of Object.entries(isObj(obj.mcp) ? obj.mcp : {})) {
    if (!isObj(v)) continue;
    const s = blank(name);
    const { type, command, url, headers, environment, env, enabled, ...extra } = v;
    s.enabled = enabled !== false;
    if (type === "remote" || url) { s.type = "http"; s.url = fromOc(url || ""); s.headers = mapVals(headers, fromOc); }
    else {
      const cmd = Array.isArray(command) ? command : command ? [command] : [];
      s.command = fromOc(cmd[0] || "");
      s.args = cmd.slice(1).map(fromOc);
      s.env = mapVals(environment || env, fromOc);
    }
    s.extra = extra;
    out.set(name, s);
  }
  return out;
}

const CX_KNOWN = new Set(["command", "args", "env", "url", "http_headers", "enabled"]);

function readCx(text) {
  const out = new Map();
  const blocks = tomlBlocks(text).filter((b) => b.path && b.path[0] === "mcp_servers" && b.path.length >= 2);
  for (const b of blocks) {
    const name = b.path[1];
    const s = out.get(name) || { ...blank(name), extra: { entries: [], tables: [] } };
    out.set(name, s);
    const entries = tomlEntries(text, b);
    if (b.path.length === 2) {
      for (const { key, raw } of entries) {
        const v = parseTomlValue(raw);
        if (!CX_KNOWN.has(key) || v === undefined) { s.extra.entries.push({ key, raw }); continue; }
        if (key === "command") s.command = v;
        else if (key === "args") s.args = Array.isArray(v) ? v : [];
        else if (key === "url") { s.url = v; s.type = "http"; }
        else if (key === "enabled") s.enabled = v !== false;
        else if (key === "env" && isObj(v)) s.env = v;
        else if (key === "http_headers" && isObj(v)) s.headers = v;
        else s.extra.entries.push({ key, raw });
      }
    } else if (b.path.length === 3 && (b.path[2] === "env" || b.path[2] === "http_headers")) {
      const target = {};
      for (const { key, raw } of entries) { const v = parseTomlValue(raw); if (typeof v === "string") target[key] = v; }
      if (b.path[2] === "env") s.env = target; else s.headers = target;
    } else {
      s.extra.tables.push(text.slice(b.start, b.end).replace(/\s+$/, ""));
    }
  }
  return out;
}

function readCl(text) {
  const out = new Map();
  const obj = parseJsonc(text || "{}");
  for (const [name, v] of Object.entries(isObj(obj.mcpServers) ? obj.mcpServers : {})) {
    if (!isObj(v)) continue;
    const s = blank(name);
    const { type, command, args, env, url, headers, ...extra } = v;
    if (type === "http" || type === "sse" || url) {
      s.type = "http"; s.url = url || ""; s.headers = headers || {};
      if (type === "sse") extra.type = "sse";
    } else {
      s.command = command || ""; s.args = Array.isArray(args) ? args : []; s.env = env || {};
    }
    s.extra = extra;
    out.set(name, s);
  }
  return out;
}

const READERS = { oc: readOc, cx: readCx, cl: readCl };
export const readMcp = (h, text) => READERS[h](text ?? "");

/* ================= escritura ================= */

const withoutEmpty = (o) => (Object.keys(o).length ? o : undefined);

function buildOc(s) {
  const base = s.type === "http"
    ? { type: "remote", url: toOc(s.url), headers: withoutEmpty(mapVals(s.headers, toOc)) }
    : { type: "local", command: [s.command, ...s.args].map(toOc), environment: withoutEmpty(mapVals(s.env, toOc)) };
  return { ...base, enabled: s.enabled, ...(s.extra || {}) };
}

function buildCl(s) {
  const base = s.type === "http"
    ? { type: "http", url: s.url, headers: withoutEmpty(s.headers) }
    : { type: "stdio", command: s.command, args: s.args, env: withoutEmpty(s.env) };
  const extra = s.extra || {};
  return { ...base, ...extra, ...(extra.type ? { type: extra.type } : {}) };
}

function buildCx(s) {
  const key = tomlKey(s.name);
  const lines = [`[mcp_servers.${key}]`];
  if (s.type === "http") lines.push(`url = ${tomlValue(s.url)}`);
  else { lines.push(`command = ${tomlValue(s.command)}`); if (s.args.length) lines.push(`args = ${tomlValue(s.args)}`); }
  if (!s.enabled) lines.push("enabled = false");
  for (const { key: k, raw } of s.extra?.entries || []) lines.push(`${tomlKey(k)} = ${raw}`);
  const table = (suffix, obj) => (Object.keys(obj).length ? ["", `[mcp_servers.${key}.${suffix}]`, ...Object.entries(obj).map(([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`)] : []);
  lines.push(...table("env", s.type === "http" ? {} : s.env), ...table("http_headers", s.type === "http" ? s.headers : {}));
  for (const t of s.extra?.tables || []) lines.push("", t);
  return lines.join("\n");
}

/** Texto nuevo del archivo de `h` con `server` (o sin el servidor `name` si es null). Lanza si el archivo no se puede leer. */
export function writeMcp(h, text, name, server) {
  const src = text ?? "";
  if (h === "oc") {
    const m = src.trim() ? jsoncMember(src, "mcp") : null;
    const current = m ? parseJsonc(src.slice(m.valStart, m.valEnd)) : {};
    const next = { ...(isObj(current) ? current : {}) };
    if (server) next[name] = buildOc(server); else delete next[name];
    return setJsoncMember(src, "mcp", next);
  }
  if (h === "cx") return setTomlTables(src, ["mcp_servers", name], server ? buildCx({ ...server, name }) : null);
  const obj = parseJsonc(src.trim() ? src : "{}");
  const servers = { ...(isObj(obj.mcpServers) ? obj.mcpServers : {}) };
  if (server) servers[name] = buildCl(server); else delete servers[name];
  return `${JSON.stringify({ ...obj, mcpServers: servers }, null, 2)}\n`;
}

/** ¿Reescribir el bloque `mcp` de opencode.jsonc perdería comentarios? */
export function ocBlockHasComments(text) {
  const m = text?.trim() ? jsoncMember(text, "mcp") : null;
  return !!m && hasJsoncComments(text.slice(m.valStart, m.valEnd));
}

/* ================= comparación ================= */

const sortedEntries = (o) => Object.entries(o || {}).sort(([a], [b]) => a.localeCompare(b));

/** Igualdad funcional entre dos servidores neutros; `ignoreEnabled` para Claude, que no puede deshabilitar. */
export function sameServer(a, b, { ignoreEnabled = false } = {}) {
  if (a.type !== b.type) return false;
  if (!ignoreEnabled && a.enabled !== b.enabled) return false;
  if (a.type === "http") return a.url === b.url && JSON.stringify(sortedEntries(a.headers)) === JSON.stringify(sortedEntries(b.headers));
  return a.command === b.command && JSON.stringify(a.args) === JSON.stringify(b.args) && JSON.stringify(sortedEntries(a.env)) === JSON.stringify(sortedEntries(b.env));
}

/**
 * Filas por nombre: estado en cada harness (`missing`, `same`, `different`) respecto del primero que lo tiene.
 * servers: { oc: Map, cx: Map, cl: Map }
 */
export function mcpRows(servers) {
  const names = [...new Set(MCP_HARNESS.flatMap((h) => [...(servers[h]?.keys() || [])]))].sort((a, b) => a.localeCompare(b));
  return names.map((name) => {
    const present = Object.fromEntries(MCP_HARNESS.map((h) => [h, servers[h]?.get(name) || null]));
    const refH = MCP_HARNESS.find((h) => present[h]);
    const ref = present[refH];
    const cells = Object.fromEntries(MCP_HARNESS.map((h) => [h, !present[h] ? "missing" : sameServer(ref, present[h], { ignoreEnabled: h === "cl" || refH === "cl" }) ? "same" : "different"]));
    return { name, present, refH, ref, cells, attention: Object.values(cells).includes("different") };
  });
}

/** MCP del equipo que el repo no tiene (`new`) o tiene distintos (`different`), por harness. */
export function machineDiff(repoServers, machineServers) {
  const out = [];
  for (const h of MCP_HARNESS) {
    for (const [name, srv] of machineServers[h] || []) {
      const mine = repoServers[h]?.get(name);
      if (!mine) out.push({ h, name, state: "new", server: srv });
      else if (!sameServer(mine, srv, { ignoreEnabled: h === "cl" })) out.push({ h, name, state: "different", server: srv });
    }
  }
  return out;
}

/* ================= avisos y secretos ================= */

const SECRET_KEY = /key|token|secret|authorization|password|passwd|bearer/i;
const isRef = (v) => /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(String(v)) || /^Bearer \$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(String(v));

/** Valores de env/cabeceras que se guardarían en claro en el repo (no son referencias a variables). */
export function literalSecrets(s) {
  const pairs = [...Object.entries(s.env || {}), ...Object.entries(s.headers || {})];
  return pairs.filter(([k, v]) => v && SECRET_KEY.test(k) && !isRef(v)).map(([k]) => k);
}

export const maskValue = (v) => (isRef(v) ? String(v) : "••••••••");

/** Avisos al escribir `s` en el harness `to` (pérdidas de opciones, sintaxis y secretos en claro). */
export function mcpWarnings(s, to, { from = null, existing = null, platform = "" } = {}) {
  const out = [];
  if (to === "cl" && !s.enabled) out.push("Claude Code no permite deshabilitar un MCP a nivel de usuario: se añade activo.");
  const hasVar = [...Object.values(s.env || {}), ...Object.values(s.headers || {}), s.url, s.command, ...(s.args || [])].some((v) => /\$\{[^}]+\}/.test(String(v)));
  if (to === "cx" && hasVar) out.push("Codex no expande variables ${…} en env ni cabeceras: el valor se guardaría literal. Escribe el valor directo o usa las opciones propias de Codex.");
  if (to === "cl" && platform === "win32" && s.type === "stdio" && /^npx(\.cmd)?$/i.test(s.command)) out.push("En Windows, Claude Code necesita `cmd /c npx …` para los MCP locales con npx; si no conecta, cambia el comando a «cmd» con argumentos «/c npx …».");
  if (from && from !== to && !existing && s.extra) {
    const lost = from === "cx" ? [...(s.extra.entries || []).map((e) => e.key), ...((s.extra.tables || []).length ? ["subtablas"] : [])] : Object.keys(s.extra);
    if (lost.length) out.push(`Se pierden opciones propias de ${from === "oc" ? "OpenCode" : from === "cx" ? "Codex" : "Claude Code"} que el destino no entiende: ${lost.join(", ")}.`);
  }
  const secrets = literalSecrets(s);
  if (secrets.length) out.push(`Se guardará en claro en el repo: ${secrets.join(", ")}. Mantén el repositorio privado.`);
  return out;
}

/** Extra vacío del formato destino (para servidores nuevos o copiados de otro harness). */
export const emptyExtra = (h) => (h === "cx" ? { entries: [], tables: [] } : {});

/** Problemas que impiden guardar un servidor (lista vacía = válido). */
export function validateServer(s) {
  const errors = [];
  if (!MCP_NAME.test(s.name || "")) errors.push("El nombre solo admite letras, números, «.», «-» y «_», y debe empezar por letra o número.");
  if (s.type === "http") {
    if (!/^https?:\/\/\S+$/.test(s.url || "")) errors.push("La URL debe empezar por http:// o https://.");
  } else if (!s.command?.trim()) errors.push("Falta el comando.");
  return errors;
}

/* ================= formulario: texto ⇄ modelo ================= */

/** «npx -y "paquete con espacios"» → ["npx", "-y", "paquete con espacios"]. */
export function parseCommandLine(line) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line || ""))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

export const formatCommandLine = (parts) => parts.map((p) => (/[\s"']/.test(p) || p === "" ? JSON.stringify(p) : p)).join(" ");

/** Líneas «clave<sep>valor» → objeto (ignora vacías y las que no tienen separador). */
export function parseKv(text, sep) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const i = line.indexOf(sep);
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    if (k) out[k] = line.slice(i + sep.length).trim();
  }
  return out;
}

export const formatKv = (obj, sep) => Object.entries(obj || {}).map(([k, v]) => `${k}${sep}${v}`).join("\n");
