// Conversiones entre formatos de harness (reglas de opencode/skills/sync-agents/SKILL.md).
// Módulo puro: no accede al DOM ni al sistema de archivos.

/* ---------- frontmatter YAML línea a línea (preserva orden y formato) ---------- */

export function splitFrontmatter(text) {
  const t = String(text).replace(/\r\n/g, "\n");
  const m = t.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return { entries: [], body: t, has: false };
  const entries = [];
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z0-9_-]+):(.*)$/);
    if (kv) entries.push({ key: kv[1], lines: [line] });
    else if (entries.length) entries[entries.length - 1].lines.push(line);
    else entries.push({ key: null, lines: [line] });
  }
  return { entries, body: t.slice(m[0].length), has: true };
}

export function joinFrontmatter(entries, body) {
  if (!entries.length) return body;
  return `---\n${entries.flatMap((e) => e.lines).join("\n")}\n---\n${body}`;
}

export function unquote(v) {
  const s = String(v).trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length > 1) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length > 1) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

const BLOCK_SCALAR = /^[>|][+-]?\d?$/;

/** Valor de una clave: soporta escalares en bloque (>, >-, |, |-) y valores planos en varias líneas. */
function valueOf(e) {
  const first = e.lines[0].slice(e.key.length + 1).trim();
  const rest = e.lines.slice(1);
  if (!rest.length) return unquote(first);
  const dedent = rest.map((l) => l.replace(/^\s+/, ""));
  if (BLOCK_SCALAR.test(first)) {
    const literal = first.startsWith("|");
    let out = "";
    // Plegado (>): una línea en blanco es un salto; el resto se une con espacio. Literal (|): se conserva cada salto.
    dedent.forEach((l, i) => { out += i === 0 ? l : literal ? `\n${l}` : l === "" ? "\n" : out.endsWith("\n") ? l : ` ${l}`; });
    return first.endsWith("+") ? out : out.replace(/\n+$/, "");
  }
  // Lista o mapa anidado: no es un escalar, se deja vacío como antes.
  if (!first) return "";
  return unquote([first, ...dedent.filter(Boolean)].join(" "));
}

export function metaOf(entries) {
  const meta = {};
  for (const e of entries) {
    if (!e.key) continue;
    meta[e.key] = valueOf(e);
  }
  return meta;
}

export function yamlScalar(v) {
  const s = String(v);
  return /^[A-Za-z0-9][^:#"'{}[\],&*!|>%@`\n]*$/.test(s) && s.trim() === s ? s : JSON.stringify(s);
}

const entry = (key, value) => ({ key, lines: [`${key}: ${yamlScalar(value)}`] });

export function parseFrontmatter(text) {
  const { entries, body } = splitFrontmatter(text);
  return { meta: metaOf(entries), body };
}

/* ---------- comandos OpenCode <-> Claude Code ---------- */

const OC_ONLY = ["agent", "model", "subtask"];
const CLAUDE_ONLY = ["argument-hint", "allowed-tools", "disable-model-invocation"];
const SIDE_EFFECTS = /\b(commit|push|reset --hard|Remove-Item|rm -rf|del)\b/i;

export function deriveAllowedTools(body) {
  const tools = [];
  const notes = [];
  for (const m of String(body).matchAll(/!`([^`]+)`/g)) {
    const cmd = m[1].trim();
    if (/[|<>;&]/.test(cmd)) {
      notes.push(`La inyección «${cmd}» usa tuberías o redirecciones: allowed-tools no la cubre; conviértela en una instrucción bajo demanda.`);
      continue;
    }
    const [bin, sub] = cmd.split(/\s+/);
    const tool = `Bash(${bin}${sub && !sub.startsWith("-") ? ` ${sub}` : ""}:*)`;
    if (!tools.includes(tool)) tools.push(tool);
  }
  return { tools, notes };
}

/** Conserva las claves propias del destino que ya existían (metadatos curados a mano). */
function keepTargetKeys(entries, existingText, keys) {
  if (!existingText) return entries;
  const prev = splitFrontmatter(existingText).entries;
  const out = [...entries];
  for (const e of prev) {
    if (keys.includes(e.key) && !out.some((x) => x.key === e.key)) out.push(e);
  }
  return out;
}

export function commandOcToClaude(text, { disableModelInvocation = false, existing = null } = {}) {
  const fm = splitFrontmatter(text);
  const losses = [];
  let entries = fm.entries.filter((e) => {
    if (OC_ONLY.includes(e.key)) { losses.push(`Se quita «${e.key}»: Claude Code no lo admite.`); return false; }
    return true;
  });
  entries = keepTargetKeys(entries, existing, CLAUDE_ONLY);
  const has = (k) => entries.some((e) => e.key === k);
  if (/\$ARGUMENTS/.test(fm.body) && !has("argument-hint")) entries.push(entry("argument-hint", "[argumentos]"));
  const { tools, notes } = deriveAllowedTools(fm.body);
  if (tools.length && !has("allowed-tools")) entries.push(entry("allowed-tools", tools.join(", ")));
  if (disableModelInvocation && !has("disable-model-invocation")) {
    entries.push({ key: "disable-model-invocation", lines: ["disable-model-invocation: true"] });
  }
  return { text: joinFrontmatter(entries, fm.body), losses, notes, sideEffects: SIDE_EFFECTS.test(fm.body) };
}

export function commandClaudeToOc(text, { existing = null } = {}) {
  const fm = splitFrontmatter(text);
  const losses = [];
  let entries = fm.entries.filter((e) => {
    if (CLAUDE_ONLY.includes(e.key)) { losses.push(`Se pierde «${e.key}»: OpenCode no lo admite.`); return false; }
    return true;
  });
  entries = keepTargetKeys(entries, existing, OC_ONLY);
  return { text: joinFrontmatter(entries, fm.body), losses, notes: [], sideEffects: false };
}

/* ---------- agentes .md <-> .toml ---------- */

const CRITICAL_KEYS = ["tools", "disallowedTools", "permission", "permissionMode", "sandbox_mode", "mcp_servers", "mcpServers"];

export function agentFromMarkdown(text, fallbackName) {
  const fm = splitFrontmatter(text);
  const meta = metaOf(fm.entries);
  return {
    name: meta.name || fallbackName,
    description: meta.description || "",
    instructions: fm.body.replace(/^\n+/, "").trimEnd(),
    extras: fm.entries.filter((e) => e.key && !["name", "description"].includes(e.key)).map((e) => e.key),
  };
}

function tomlString(text, key) {
  const multi = text.match(new RegExp(`^${key}\\s*=\\s*("""|''')\\n?([\\s\\S]*?)\\1`, "m"));
  if (multi) {
    if (multi[1] === "'''") return multi[2];
    return multi[2].replace(/\\\n\s*/g, "").replace(/\\(["\\nt])/g, (_, c) => ({ n: "\n", t: "\t" }[c] || c));
  }
  const single = text.match(new RegExp(`^${key}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|'[^']*')`, "m"));
  if (!single) return "";
  return single[1].startsWith("'") ? single[1].slice(1, -1) : unquote(single[1]);
}

export function agentFromToml(text, fallbackName) {
  const t = String(text).replace(/\r\n/g, "\n");
  const keys = [...t.matchAll(/^([A-Za-z0-9_]+)\s*=/gm)].map((m) => m[1]);
  const tables = [...t.matchAll(/^\[+([^\]]+)\]+/gm)].map((m) => m[1].split(".")[0]);
  return {
    name: tomlString(t, "name") || fallbackName,
    description: tomlString(t, "description"),
    instructions: tomlString(t, "developer_instructions").trimEnd(),
    extras: [...new Set([...keys, ...tables])].filter((k) => !["name", "description", "developer_instructions"].includes(k)),
  };
}

const AGENT_CORE_KEYS = ["name", "description"];
const TOML_CORE_KEYS = ["name", "description", "developer_instructions"];

/** Claves propias que ya tenía el archivo destino de un agente .md (model, tools, color…). */
function mdTargetEntries(existing) {
  if (!existing) return [];
  return splitFrontmatter(existing).entries.filter((e) => e.key && !AGENT_CORE_KEYS.includes(e.key));
}

/**
 * Recorre un TOML separando las claves de primer nivel de las tablas ([x]).
 * Respeta cadenas multilínea (""" y ''') y arrays que ocupan varias líneas, para no confundir
 * una línea de las instrucciones que empiece por «[» con una tabla.
 */
export function tomlStatements(text) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const statements = [];
  const tail = [];
  let multi = null;
  let depth = 0;
  let current = null;
  let inTables = false;
  const stripStrings = (s) => s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
  for (const line of lines) {
    if (inTables) { tail.push(line); continue; }
    if (multi) {
      current.lines.push(line);
      if ((line.split(multi).length - 1) % 2 === 1) multi = null;
      continue;
    }
    if (depth > 0) {
      current.lines.push(line);
      depth += (stripStrings(line).match(/\[/g) || []).length - (stripStrings(line).match(/\]/g) || []).length;
      continue;
    }
    if (/^\[+[^\]]+\]+\s*(#.*)?$/.test(line)) { inTables = true; tail.push(line); continue; }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=(.*)$/);
    if (kv) {
      current = { key: kv[1], lines: [line] };
      statements.push(current);
      const rest = kv[2];
      for (const d of ['"""', "'''"]) {
        if ((rest.split(d).length - 1) % 2 === 1) { multi = d; break; }
      }
      if (!multi) {
        const flat = stripStrings(rest);
        depth = Math.max(0, (flat.match(/\[/g) || []).length - (flat.match(/\]/g) || []).length);
      }
    } else if (current && line.trim() === "") {
      // línea en blanco entre claves: no pertenece a ninguna
    } else if (line.trim() && !line.trim().startsWith("#")) {
      if (current) current.lines.push(line);
    }
  }
  return { statements, tail: tail.join("\n").replace(/\s+$/, "") };
}

/** Claves de primer nivel y tablas del TOML destino que se conservan al reescribirlo. */
function tomlTargetExtras(existing) {
  if (!existing) return { statements: [], tail: "" };
  const parsed = tomlStatements(existing);
  return { statements: parsed.statements.filter((s) => !TOML_CORE_KEYS.includes(s.key)), tail: parsed.tail };
}

/** Nombres de las claves propias del destino que se conservarán (para avisarlo en el plan). */
export function agentKeptKeys(existing, isToml) {
  if (!existing) return [];
  if (!isToml) return mdTargetEntries(existing).map((e) => e.key);
  const { statements, tail } = tomlTargetExtras(existing);
  const tables = [...tail.matchAll(/^\[+([^\]]+)\]+/gm)].map((m) => m[1].split(".")[0]);
  return [...new Set([...statements.map((s) => s.key), ...tables])];
}

export function agentToMarkdown(agent, harness, existing = null) {
  const entries = harness === "cl" ? [entry("name", agent.name), entry("description", agent.description)] : [entry("description", agent.description)];
  return joinFrontmatter([...entries, ...mdTargetEntries(existing)], `\n${agent.instructions}\n`);
}

export function agentToToml(agent, existing = null) {
  const instr = agent.instructions;
  const block = instr.includes("'''")
    ? `"""\n${instr.replace(/\\/g, "\\\\").replace(/"""/g, '""\\"')}\n"""`
    : `'''\n${instr}\n'''`;
  const core = `name = ${JSON.stringify(agent.name)}\ndescription = ${JSON.stringify(agent.description)}\ndeveloper_instructions = ${block}\n`;
  const { statements, tail } = tomlTargetExtras(existing);
  const kept = statements.map((s) => s.lines.join("\n")).join("\n");
  return `${core}${kept ? `${kept}\n` : ""}${tail ? `\n${tail}\n` : ""}`;
}

export function agentLosses(agent) {
  return agent.extras.map((k) => ({
    key: k,
    critical: CRITICAL_KEYS.includes(k),
    text: CRITICAL_KEYS.includes(k)
      ? `«${k}» controla permisos o herramientas y no se traslada: el agente destino tendrá los permisos por defecto de su harness.`
      : `«${k}» no tiene equivalente directo y no se traslada.`,
  }));
}

/** Claves de permisos o herramientas presentes en un archivo de agente (md o toml). */
export function criticalKeysIn(kind, text) {
  const keys = kind === "agent-toml"
    ? [...tomlStatements(text).statements.map((s) => s.key), ...[...String(text).matchAll(/^\[+([^\]]+)\]+/gm)].map((m) => m[1].split(".")[0])]
    : splitFrontmatter(text).entries.map((e) => e.key);
  return [...new Set(keys.filter((k) => CRITICAL_KEYS.includes(k)))];
}

/* ---------- compatibilidad de skills y validación de lo generado ---------- */

// Codex solo reconoce name y description en SKILL.md (harness-sync/references/formats.md).
const CODEX_UNSUPPORTED_KEYS = ["allowed-tools", "disallowed-tools", "model", "effort", "context", "hooks", "paths", "argument-hint", "arguments", "agent", "when_to_use", "disable-model-invocation", "user-invocable"];

/** Avisos al llevar el texto de un SKILL.md a un harness distinto (hoy solo Codex impone restricciones). */
export function checkSkillCompat(text, target) {
  if (target !== "cx" || !text) return [];
  const fm = splitFrontmatter(text);
  const warnings = [];
  const found = fm.entries.filter((e) => e.key && CODEX_UNSUPPORTED_KEYS.includes(e.key)).map((e) => e.key);
  if (found.length) warnings.push(`Codex no admite ${found.map((k) => `«${k}»`).join(", ")} en SKILL.md: se copia tal cual y Codex lo ignorará.`);
  if (/\$ARGUMENTS|\$\{CLAUDE_(SKILL|PROJECT)_DIR\}/.test(fm.body)) warnings.push("El cuerpo usa sustituciones de Claude Code ($ARGUMENTS o ${CLAUDE_…}) que Codex no expande: aparecerán como texto literal.");
  if (/!`[^`]+`/.test(fm.body)) warnings.push("El cuerpo inyecta comandos con !`…`, que Codex no ejecuta: se verá el texto sin expandir.");
  return warnings;
}

/**
 * Comprueba la estructura mínima de un archivo generado. Devuelve la lista de problemas (vacía si es válido).
 * kind: skill | command | agent-md-oc | agent-md-cl | agent-toml
 */
export function validateOutput(kind, text) {
  const problems = [];
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  if (!t.trim()) return ["El archivo generado está vacío."];
  if (kind === "agent-toml") {
    for (const q of ['"""', "'''"]) if ((t.split(q).length - 1) % 2 === 1) problems.push(`Hay una cadena multilínea sin cerrar (${q}).`);
    const parsed = tomlStatements(t);
    for (const key of TOML_CORE_KEYS) {
      const st = parsed.statements.find((s) => s.key === key);
      if (!st) problems.push(`Falta la clave obligatoria «${key}».`);
      else if (!tomlString(t, key).trim()) problems.push(`La clave «${key}» está vacía.`);
    }
    return problems;
  }
  const hasOpen = /^---[ \t]*\n/.test(t);
  const fm = splitFrontmatter(t);
  if (hasOpen && !fm.has) problems.push("El frontmatter empieza con «---» pero no se cierra.");
  const meta = metaOf(fm.entries);
  const needDescription = kind === "skill" || kind.startsWith("agent-md");
  if (needDescription && !meta.description?.trim()) problems.push("Falta «description» en el frontmatter.");
  if (needDescription && meta.description && BLOCK_SCALAR.test(meta.description.trim())) problems.push("La descripción es solo un indicador de bloque YAML, sin texto.");
  if (kind === "skill" && !meta.name?.trim()) problems.push("Falta «name» en el frontmatter.");
  if (kind === "agent-md-cl") {
    if (!meta.name?.trim()) problems.push("Falta «name» en el frontmatter.");
    else if (meta.name.includes(":")) problems.push("«name» no puede contener «:» en Claude Code.");
  }
  if (!fm.body.trim()) problems.push("El cuerpo está vacío.");
  return problems;
}

/* ---------- plantillas para crear ---------- */

export function skillTemplate({ name, description, body }) {
  const title = name.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  return `---\nname: ${name}\ndescription: ${yamlScalar(description)}\n---\n\n# ${title}\n\n${(body || "Describe aquí cuándo usar la skill y los pasos que sigue.").trim()}\n`;
}

export function commandTemplate({ description, body }) {
  return `---\ndescription: ${yamlScalar(description)}\n---\n\n${(body || "Instrucciones del comando. Usa $ARGUMENTS para la entrada.").trim()}\n`;
}
