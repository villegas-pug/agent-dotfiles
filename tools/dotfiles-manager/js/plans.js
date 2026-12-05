// Constructores de planes para cada acción de sincronización. Módulo puro.
import { join } from "./util.js";
import {
  commandOcToClaude, commandClaudeToOc, agentFromMarkdown, agentFromToml, agentToMarkdown, agentToToml, agentLosses, agentKeptKeys,
  skillTemplate, commandTemplate, checkSkillCompat, validateOutput,
} from "./convert.js";
import { pwshArgs } from "./links.js";
import { depCommand } from "./deps.js";
import { FONTS_SCRIPT, FONTS_RESTART_NOTE, newFontsScriptPath, fontsArgs } from "./fonts.js";

export const HARNESS = { oc: "OpenCode", cx: "Codex", cl: "Claude Code" };

const skillDir = (repo, h, name) => join(repo, h === "oc" ? "opencode/skills" : "codex/skills", name);
const commandPath = (repo, h, name) => join(repo, h === "oc" ? "opencode/commands" : "claude/commands", `${name}.md`);
export const agentPath = (repo, h, name) =>
  h === "cx" ? join(repo, "codex/agents", `${name}.toml`) : join(repo, h === "oc" ? "opencode/agents" : "claude/agents", `${name}.md`);

const VALIDATION_KIND = { oc: "agent-md-oc", cl: "agent-md-cl", cx: "agent-toml" };

/** Valida los textos generados de un plan: los problemas bloquean «Aplicar» y se muestran como errores. */
function withValidation(plan, checks) {
  const errors = [];
  for (const { kind, text, rel } of checks) for (const p of validateOutput(kind, text)) errors.push(`${rel}: ${p}`);
  return errors.length ? { ...plan, errors, blocked: true } : plan;
}

/**
 * Copia archivo a archivo; los ignorados (p. ej. agents/openai.yaml) nunca están en los mapas, así que se conservan.
 * skillText (opcional): contenido de SKILL.md de origen, para avisar de claves que el destino no admite.
 */
export function planSkillSync(item, from, repo, { skillText = null } = {}) {
  const to = from === "oc" ? "cx" : "oc";
  const src = item[from];
  const dst = item[to];
  const srcRoot = skillDir(repo, from, item.name);
  const dstRoot = skillDir(repo, to, item.name);
  const ops = [];
  for (const [rel, hash] of src.files) {
    const dh = dst?.files.get(rel);
    if (dh === hash) continue;
    ops.push({ verb: dh ? "replace" : "create", from: join(srcRoot, rel), path: join(dstRoot, rel), rel: `${item.name}/${rel}` });
  }
  for (const rel of dst?.files.keys() || []) {
    if (!src.files.has(rel)) ops.push({ verb: "trash", path: join(dstRoot, rel), rel: `${item.name}/${rel}` });
  }
  const warnings = [];
  if (item.issue === "intentional") warnings.push(`«${item.name}» está marcada como divergencia intencional en dotfiles-manager.json: sincronizarla elimina esa diferencia a propósito.`);
  if (to === "oc") warnings.push("Claude Code usa la copia de OpenCode: este cambio también le llega.");
  const compat = checkSkillCompat(skillText, to);
  warnings.push(...compat);
  const skillOp = ops.findIndex((o) => o.rel === `${item.name}/SKILL.md` && o.verb !== "trash");
  const plan = {
    title: `Skill ${item.name}: ${HARNESS[from]} → ${HARNESS[to]}`, ops, warnings, notes: [],
    adapt: compat.length && skillOp >= 0 ? [{ opIndex: skillOp, kind: "skill", fromLabel: HARNESS[from], toLabel: HARNESS[to], source: skillText, existing: null }] : [],
  };
  return skillText ? withValidation(plan, [{ kind: "skill", text: skillText, rel: `${item.name}/SKILL.md` }]) : plan;
}

export function planCommandSync(item, from, repo, { disableModelInvocation = false } = {}) {
  const to = from === "oc" ? "cl" : "oc";
  const conv = from === "oc"
    ? commandOcToClaude(item.oc.text, { disableModelInvocation, existing: item.cl?.text })
    : commandClaudeToOc(item.cl.text, { existing: item.oc?.text });
  const path = commandPath(repo, to, item.name);
  const rel = `${to === "oc" ? "opencode" : "claude"}/commands/${item.name}.md`;
  return withValidation({
    title: `Comando ${item.name}: ${HARNESS[from]} → ${HARNESS[to]}`,
    ops: [{ verb: item[to] ? "replace" : "create", path, text: conv.text, rel }],
    warnings: conv.losses,
    notes: conv.notes,
    sideEffects: conv.sideEffects,
    adapt: [{ opIndex: 0, kind: to === "cl" ? "command-cl" : "command-oc", fromLabel: HARNESS[from], toLabel: HARNESS[to], source: item[from].text, existing: item[to]?.text ?? null }],
  }, [{ kind: "command", text: conv.text, rel }]);
}

export function readAgent(item, h) {
  const v = item[h];
  return h === "cx" ? agentFromToml(v.text, item.name) : agentFromMarkdown(v.text, item.name);
}

export function planAgentSync(item, from, targets, repo) {
  const agent = readAgent(item, from);
  const losses = agentLosses(agent);
  const notes = [];
  const ops = targets.map((h) => {
    const existing = item[h]?.text ?? null;
    const kept = agentKeptKeys(existing, h === "cx");
    const rel = `${h === "oc" ? "opencode" : h === "cx" ? "codex" : "claude"}/agents/${item.name}.${h === "cx" ? "toml" : "md"}`;
    if (kept.length) notes.push(`${rel}: se conservan las claves propias del destino (${kept.map((k) => `«${k}»`).join(", ")}).`);
    return {
      verb: item[h] ? "replace" : "create",
      path: agentPath(repo, h, item.name),
      text: h === "cx" ? agentToToml(agent, existing) : agentToMarkdown(agent, h, existing),
      rel,
    };
  });
  return withValidation({
    title: `Agente ${item.name}: ${HARNESS[from]} → ${targets.map((t) => HARNESS[t]).join(", ")}`,
    ops,
    warnings: losses.map((l) => l.text),
    critical: losses.some((l) => l.critical),
    notes,
    adapt: targets.map((h, i) => ({ opIndex: i, kind: VALIDATION_KIND[h], fromLabel: HARNESS[from], toLabel: HARNESS[h], source: item[from].text, existing: item[h]?.text ?? null })),
  }, ops.map((op, i) => ({ kind: VALIDATION_KIND[targets[i]], text: op.text, rel: op.rel })));
}

export function planEdit(path, rel, text) {
  return { title: `Guardar ${rel}`, ops: [{ verb: "replace", path, text, rel }], warnings: [], notes: [] };
}

export function planCreate({ type, name, description, body, targets }, repo) {
  const ops = [];
  if (type === "skill") {
    const text = skillTemplate({ name, description, body });
    for (const h of targets) ops.push({ verb: "create", path: join(skillDir(repo, h, name), "SKILL.md"), text, rel: `${h === "oc" ? "opencode" : "codex"}/skills/${name}/SKILL.md` });
  } else if (type === "command") {
    const ocText = commandTemplate({ description, body });
    if (targets.includes("oc")) ops.push({ verb: "create", path: commandPath(repo, "oc", name), text: ocText, rel: `opencode/commands/${name}.md` });
    if (targets.includes("cl")) ops.push({ verb: "create", path: commandPath(repo, "cl", name), text: commandOcToClaude(ocText).text, rel: `claude/commands/${name}.md` });
  } else {
    const agent = { name, description, instructions: (body || "Instrucciones del agente.").trim(), extras: [] };
    for (const h of targets) {
      ops.push({ verb: "create", path: agentPath(repo, h, name), text: h === "cx" ? agentToToml(agent) : agentToMarkdown(agent, h), rel: `${h === "oc" ? "opencode" : h === "cx" ? "codex" : "claude"}/agents/${name}.${h === "cx" ? "toml" : "md"}` });
    }
  }
  const notes = type === "skill" ? ["Claude Code la recibirá al enlazarla: después ejecuta «Enlazar» en Enlaces."] : [];
  return { title: `Crear ${type === "skill" ? "skill" : type === "command" ? "comando" : "agente"} ${name}`, ops, warnings: [], notes };
}

/** Lote no destructivo: solo crea pares que faltan. */
export function planCreateMissing(items, repo) {
  const ops = [];
  const notes = [];
  for (const it of items) {
    if (it.kind === "skill") ops.push(...planSkillSync(it, it.issue === "only-oc" ? "oc" : "cx", repo).ops);
    else if (it.kind === "command") {
      const p = planCommandSync(it, it.issue === "only-oc" ? "oc" : "cl", repo);
      ops.push(...p.ops);
      notes.push(...p.notes);
    }
  }
  return { title: `Crear ${items.length} elementos que faltan`, ops, warnings: [], notes };
}

/** Adoptar una skill ajena al repo: copiar, retirar el original y enlazar. */
export function planAdopt(ext, files, repo) {
  const ops = [];
  for (const h of ["oc", "cx"]) {
    for (const rel of files) ops.push({ verb: "create", from: join(ext.realPath, rel), path: join(skillDir(repo, h, ext.name), rel), rel: `${h === "oc" ? "opencode" : "codex"}/skills/${ext.name}/${rel}` });
  }
  ops.push(ext.isLink ? { verb: "unlink", path: ext.path, rel: ext.display } : { verb: "trash", path: ext.path, rel: ext.display });
  ops.push({ verb: "run", file: "pwsh", args: pwshArgs(repo), cwd: repo, label: "install.ps1 (enlazar)", timeout: 120000 });
  const warnings = ext.isLink ? [`${ext.display} es un enlace gestionado por otra herramienta (${ext.realPath}). Tras adoptarla, esa herramienta ya no la actualizará aquí.`] : [];
  return { title: `Adoptar ${ext.name} al repo`, ops, warnings, notes: ["Queda lista para commit en la sección Git."] };
}

/** Instala solo lo que falta o tiene otra versión. `outside`: winget instala bajo AppData, que la app puede no poder tocar. */
export function planDeps(repo, items) {
  const pending = items.filter((d) => d.state !== "ok");
  return {
    title: "Instalar dependencias de PowerShell",
    ops: pending.map((d) => {
      const command = depCommand(d);
      return { verb: "run", file: "pwsh", args: ["-NoProfile", "-Command", command], cwd: repo, label: command, timeout: 600000, outside: true };
    }),
    previewTitle: "Se instalará",
    preview: pending.map((d) => ({ verb: "would-install", label: d.state === "version-mismatch" ? "otra versión" : "instalar", target: d.version ? `${d.name} ${d.version}` : d.name })),
    warnings: ["Descarga de winget o PSGallery: necesita red. Si falla por TLS o proxy, la hoja indica la alternativa manual."],
    notes: ["Los módulos se instalan para tu usuario (-Scope CurrentUser); no hace falta administrador."],
  };
}

/** Instala TODAS las fuentes del repo que falten o estén desactualizadas, con un script temporal que se muestra en «Ver cambio». */
export function planFonts(repo, fonts) {
  const pending = fonts.items.filter((f) => f.state !== "installed");
  const script = newFontsScriptPath();
  return {
    title: "Instalar fuentes del repo",
    ops: [
      { verb: "create", path: script, text: FONTS_SCRIPT, rel: "script temporal de instalación de fuentes" },
      { verb: "run", file: "pwsh", args: fontsArgs(script, "install", repo), cwd: repo, label: `Instalar ${pending.length} fuentes (por usuario)`, timeout: 180000, outside: true },
    ],
    previewTitle: "Se copiarán y registrarán",
    preview: pending.map((f) => ({ verb: "would-copy", label: f.state === "outdated" ? "actualizar" : "instalar", target: f.rel })),
    warnings: [],
    notes: ["Se instalan solo para tu usuario (carpeta Fonts de AppData y registro HKCU); no se desinstala ninguna fuente.", FONTS_RESTART_NOTE],
  };
}

export function planInstall(repo, dry, { uninstall = false } = {}) {
  return {
    title: uninstall ? "Quitar los enlaces de este equipo" : "Enlazar el clon con este equipo",
    ops: [{ verb: "run", file: "pwsh", args: pwshArgs(repo, uninstall ? ["-Uninstall"] : []), cwd: repo, label: uninstall ? "install.ps1 -Uninstall" : "install.ps1", timeout: 120000 }],
    preview: dry.lines,
    warnings: uninstall ? ["La configuración se materializa como copia; skills, comandos y agentes dejan de estar disponibles en los harness."] : dry.lines.some((l) => /^real\b/.test(l.detail)) ? ["Hay rutas reales (no enlaces) en los destinos: install.ps1 las reemplaza sin respaldo. Revisa la lista antes de aplicar."] : [],
    notes: [],
  };
}
