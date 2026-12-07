// Edición quirúrgica de archivos de configuración (JSONC y TOML). Módulo puro, sin DOM ni disco.
// Solo se toca lo pedido: el resto del archivo (comentarios, orden, sangría) se conserva tal cual.

const isWs = (c) => c === " " || c === "\t" || c === "\n" || c === "\r";

/* ================= JSONC ================= */

/** Avanza desde `i` saltando espacios y comentarios (// y bloque). */
export function skipTrivia(text, i) {
  for (;;) {
    while (i < text.length && isWs(text[i])) i++;
    if (text.startsWith("//", i)) { const n = text.indexOf("\n", i); i = n < 0 ? text.length : n + 1; continue; }
    if (text.startsWith("/*", i)) { const n = text.indexOf("*/", i + 2); i = n < 0 ? text.length : n + 2; continue; }
    return i;
  }
}

function skipString(text, i) {
  i++;
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === '"') return i + 1;
    else i++;
  }
  return i;
}

/** Fin (exclusivo) del valor JSON que empieza en `i`. */
export function skipValue(text, i) {
  const c = text[i];
  if (c === '"') return skipString(text, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') { i = skipString(text, i); continue; }
      if (ch === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) { i = skipTrivia(text, i); continue; }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") { depth--; if (depth === 0) return i + 1; }
      i++;
    }
    return i;
  }
  while (i < text.length && !",}]".includes(text[i]) && !isWs(text[i]) && text[i] !== "/") i++;
  return i;
}

/** JSONC → JSON: quita comentarios y comas finales sin tocar el contenido de las cadenas. */
export function stripJsonc(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') { const e = skipString(text, i); out += text.slice(i, e); i = e; continue; }
    if (c === "/" && text[i + 1] === "/") { const n = text.indexOf("\n", i); i = n < 0 ? text.length : n; continue; }
    if (c === "/" && text[i + 1] === "*") { const n = text.indexOf("*/", i + 2); i = n < 0 ? text.length : n + 2; continue; }
    if (c === ",") {
      const j = skipTrivia(text, i + 1);
      if (text[j] === "}" || text[j] === "]") { i++; continue; }
    }
    out += c;
    i++;
  }
  return out;
}

export function parseJsonc(text) {
  return JSON.parse(stripJsonc(text));
}

/** ¿Hay comentarios fuera de las cadenas? Sirve para avisar de que reescribir un bloque los perdería. */
export const hasJsoncComments = (text) => /\/\/|\/\*/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'));

/** Miembros del objeto raíz: [{ key, keyStart, valStart, valEnd }] y posición de cierre. */
export function jsoncMembers(text) {
  const out = [];
  let i = skipTrivia(text, 0);
  if (text[i] !== "{") return { members: out, open: -1, close: -1 };
  const open = i;
  i++;
  for (;;) {
    i = skipTrivia(text, i);
    if (i >= text.length) return { members: out, open, close: -1 };
    if (text[i] === "}") return { members: out, open, close: i };
    if (text[i] === ",") { i++; continue; }
    if (text[i] !== '"') throw new Error("JSONC no válido: se esperaba una clave");
    const kEnd = skipString(text, i);
    let j = skipTrivia(text, kEnd);
    if (text[j] !== ":") throw new Error("JSONC no válido: falta «:»");
    j = skipTrivia(text, j + 1);
    const vEnd = skipValue(text, j);
    out.push({ key: JSON.parse(text.slice(i, kEnd)), keyStart: i, valStart: j, valEnd: vEnd });
    i = vEnd;
  }
}

export const jsoncMember = (text, key) => jsoncMembers(text).members.find((m) => m.key === key) || null;

/** Sangría de una unidad: la primera línea con sangría del archivo (tres espacios en opencode.jsonc). */
function indentUnit(text) {
  return (text.match(/^([ \t]+)\S/m) || [, "  "])[1];
}

const indentJson = (value, unit, base) => JSON.stringify(value, null, unit).split("\n").map((l, i) => (i ? base + l : l)).join("\n");

/** Fija el valor del miembro `key` del objeto raíz (lo crea al final si no existe). El resto del texto no cambia. */
export function setJsoncMember(text, key, value) {
  const src = text.trim() ? text : "{}\n";
  const unit = indentUnit(src);
  const { members, open, close } = jsoncMembers(src);
  if (open < 0) throw new Error("JSONC no válido: el documento no es un objeto");
  const m = members.find((x) => x.key === key);
  if (m) {
    const lineStart = src.lastIndexOf("\n", m.keyStart) + 1;
    const lead = src.slice(lineStart, m.keyStart);
    const base = /^[ \t]*$/.test(lead) ? lead : "";
    return src.slice(0, m.valStart) + indentJson(value, unit, base) + src.slice(m.valEnd);
  }
  const entry = `${unit}${JSON.stringify(key)}: ${indentJson(value, unit, unit.replace(/[^ \t]/g, ""))}`;
  if (!members.length) return `${src.slice(0, open + 1)}\n${entry}\n${src.slice(close)}`;
  const last = members[members.length - 1];
  const next = skipTrivia(src, last.valEnd);
  if (src[next] === ",") return `${src.slice(0, next + 1)}\n${entry},${src.slice(next + 1)}`;
  return `${src.slice(0, last.valEnd)},\n${entry}${src.slice(last.valEnd)}`;
}

/** Valor del miembro `key` del objeto raíz (o `fallback` si no existe). Lanza si el JSONC no es válido. */
export function readJsoncMember(text, key, fallback = undefined) {
  if (!text?.trim()) return fallback;
  const m = jsoncMember(text, key);
  return m ? parseJsonc(text.slice(m.valStart, m.valEnd)) : fallback;
}

/** Lee el miembro `key`, lo transforma con `fn(copia)` y lo reescribe; el resto del texto no cambia. */
export function updateJsoncMember(text, key, fn, fallback = {}) {
  const current = readJsoncMember(text, key, fallback);
  return setJsoncMember(text?.trim() ? text : "{}\n", key, fn(current));
}

/* ================= TOML (subconjunto) ================= */

/** Cambio de nivel de corchetes en una línea, ignorando cadenas y comentarios. */
function bracketDelta(line) {
  let d = 0;
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === "#") break;
    else if (c === "[") d++;
    else if (c === "]") d--;
  }
  return d;
}

function stripLineComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

/** «a."b.c".d» → ["a", "b.c", "d"]. */
export function parseTomlPath(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (s[i] === " ") i++;
    if (s[i] === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      out.push(JSON.parse(s.slice(i, j + 1)));
      i = j + 1;
    } else if (s[i] === "'") {
      const j = s.indexOf("'", i + 1);
      out.push(s.slice(i + 1, j));
      i = j + 1;
    } else {
      let j = i;
      while (j < s.length && s[j] !== "." && s[j] !== " ") j++;
      out.push(s.slice(i, j));
      i = j;
    }
    while (s[i] === " ") i++;
    if (s[i] === ".") i++;
  }
  return out;
}

/** Bloques del documento: el preámbulo (path null) y cada tabla `[a.b]`, con su rango [start, end). */
export function tomlBlocks(text) {
  const blocks = [{ path: null, start: 0, end: text.length }];
  let depth = 0;
  let pos = 0;
  for (const line of text.split("\n")) {
    const len = line.length + 1;
    if (depth <= 0) {
      const m = line.match(/^\s*\[\[?\s*(.+?)\s*\]\]?\s*(?:#.*)?\r?$/);
      if (m) {
        blocks[blocks.length - 1].end = pos;
        blocks.push({ path: parseTomlPath(m[1]), start: pos, end: text.length });
        pos += len;
        continue;
      }
      depth = 0;
    }
    depth += bracketDelta(line);
    pos += len;
  }
  return blocks;
}

const unquoteKey = (k) => (k.startsWith('"') ? JSON.parse(k) : k.startsWith("'") ? k.slice(1, -1) : k);

/** Pares clave = valor de un bloque, con el texto crudo del valor (admite arrays multilínea). */
export function tomlEntries(text, block) {
  const lines = text.slice(block.start, block.end).split("\n");
  const out = [];
  let cur = null;
  let depth = 0;
  lines.forEach((line, idx) => {
    if (idx === 0 && block.path) return;
    if (cur) { cur.raw += `\n${line}`; depth += bracketDelta(line); if (depth <= 0) { out.push(cur); cur = null; } return; }
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const eq = line.indexOf("=");
    if (eq < 0) return;
    const raw = line.slice(eq + 1).trim();
    const entry = { key: unquoteKey(line.slice(0, eq).trim()), raw };
    const d = bracketDelta(raw);
    if (d > 0) { cur = entry; depth = d; } else out.push(entry);
  });
  if (cur) out.push(cur);
  return out;
}

function splitTop(s) {
  const parts = [];
  let depth = 0;
  let q = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) { parts.push(s.slice(start, i)); start = i + 1; }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Valor TOML simple (cadena, número, booleano, array, tabla en línea). `undefined` si no se entiende. */
export function parseTomlValue(raw) {
  const s = raw.split("\n").map(stripLineComment).join("\n").trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s.startsWith('"') && !s.startsWith('"""')) { try { return JSON.parse(s); } catch { return undefined; } }
  if (s.startsWith("'") && !s.startsWith("'''")) return s.endsWith("'") && s.length > 1 ? s.slice(1, -1) : undefined;
  if (s.startsWith("[") && s.endsWith("]")) {
    const items = splitTop(s.slice(1, -1)).map(parseTomlValue);
    return items.includes(undefined) ? undefined : items;
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const obj = {};
    for (const part of splitTop(s.slice(1, -1))) {
      const eq = part.indexOf("=");
      const v = eq < 0 ? undefined : parseTomlValue(part.slice(eq + 1));
      if (v === undefined) return undefined;
      obj[unquoteKey(part.slice(0, eq).trim())] = v;
    }
    return obj;
  }
  return undefined;
}

export const tomlKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
export const tomlValue = (v) => (Array.isArray(v) ? `[${v.map(tomlValue).join(", ")}]` : typeof v === "string" ? JSON.stringify(v) : String(v));

/**
 * Sustituye todas las tablas cuyo camino empieza por `prefix` (p. ej. ["mcp_servers", "x"] incluye `.env`) por `newText`
 * (null = eliminarlas). Se inserta donde estaba la primera; si no existían, al final. El resto del archivo no cambia.
 */
export function setTomlTables(text, prefix, newText) {
  const match = (b) => b.path && prefix.every((p, i) => b.path[i] === p) && b.path.length >= prefix.length;
  const found = tomlBlocks(text).filter(match);
  const body = newText ? `${newText.replace(/\s+$/, "")}\n` : "";
  if (!found.length) {
    if (!body) return text;
    const base = text.replace(/\s+$/, "");
    return `${base ? `${base}\n\n` : ""}${body}`;
  }
  let out = text;
  for (let k = found.length - 1; k >= 0; k--) {
    const b = found[k];
    const end = b.start + out.slice(b.start, b.end).replace(/\s+$/, "").length;
    const tail = out.slice(end).replace(/^\n+/, "");
    out = k === 0 ? `${out.slice(0, b.start)}${body}${tail ? `\n${tail}` : ""}` : `${out.slice(0, b.start)}${tail}`;
  }
  return out;
}
