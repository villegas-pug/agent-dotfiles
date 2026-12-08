// Pruebas de la lógica pura (sin DOM ni disco). Ejecutar: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, relTo, worst, stripAnsi } from "../js/util.js";
import {
  commandOcToClaude, commandClaudeToOc, agentFromToml, agentToToml, agentFromMarkdown, agentToMarkdown, splitFrontmatter, metaOf,
  tomlStatements, agentKeptKeys, checkSkillCompat, validateOutput, criticalKeysIn,
} from "../js/convert.js";
import { diffLines, sideBySide, collapse, diffStats } from "../js/diff.js";
import { parseDoctor, parseActionOutput, pwshArgs, setSkip, getSkip, setSkipSupported, withoutSkipped, isInstallOp, appDataSourcesIn, sourceLabel, psLinkRows } from "../js/links.js";
import { parseStatusZ, suggestMessage, commitOps, stagePaths, branchPolicy, pushOp, WORK_BRANCH } from "../js/git.js";
import { buildModel, wrapperOf, missingCreatable } from "../js/rules.js";
import { planSkillSync, planCommandSync, planAgentSync, planCreate, planDeps, planFonts } from "../js/plans.js";
import { summarize, explainRunError, execute } from "../js/ops.js";
import { parseModules, depState, parseDepsReport, depCommand, explainDepsError, depsCheckScript, OH_MY_POSH } from "../js/deps.js";
import { fontState, parseFontsReport, fontsArgs, FONTS_SCRIPT, wtFontFaces, faceInRepo } from "../js/fonts.js";
import { aiOptions, parseJsonReply, MODELS } from "../js/ai.js";
import { buildResolutionPlan, checkoutFlag, abortOp } from "../js/conflicts.js";
import { conflictFiles, discardOps, pathsInText } from "../js/git.js";
import { parseJsonc, stripJsonc, jsoncMember, setJsoncMember, tomlBlocks, tomlEntries, parseTomlValue, setTomlTables, parseTomlPath } from "../js/cfg.js";
import { readMcp, writeMcp, mcpRows, machineDiff, sameServer, mcpWarnings, literalSecrets, maskValue, parseCommandLine, formatCommandLine, parseKv, validateServer, ocBlockHasComments } from "../js/mcp.js";
import { planMcp } from "../js/plans.js";
import { updateJsoncMember, readJsoncMember } from "../js/cfg.js";
import { readPlugins, writePlugin, readMarketplaces, writeMarketplace, validatePlugin, validateMarketplace, pluginDiff } from "../js/plugins.js";
import { modNameOfDir, parseDirs, readModDirs, setModLoaded, modRows, modDir, modsPending } from "../js/mods.js";
import { readHooks, readHooksObject, addHook, removeHook, updateHook, writeHooks, validateHook, hooksCritical, isWindowsCommand, HOOK_EVENTS } from "../js/hooks.js";
import { readClPerms, writeClPerms, validateRule, clPermsCritical, isBroadRule, readOcPerms, writeOcPerm, validateOcPerm, readCxPerms } from "../js/perms.js";
import { planCfgEdit, planPlugin, planMod, planHooks, planClPerms, planOcPerm } from "../js/plans.js";
import { checkStep, buildRescuePlan, buildRescuePrompt, isDiverged, MAX_STEPS } from "../js/rescue.js";

test("util: join, relTo y worst", () => {
  assert.equal(join("F:/repo/", "opencode/skills", "x"), "F:/repo/opencode/skills/x");
  assert.equal(join("C:\\Users\\a", ".claude"), "C:/Users/a/.claude");
  assert.equal(relTo("F:/Repo", "f:/repo/a/b.md"), "a/b.md");
  assert.equal(worst("ok", "info", "warn"), "warn");
});

test("convert: comando OpenCode → Claude aplica las reglas de sync-agents", () => {
  const oc = "---\ndescription: Hace commit\nagent: build\n---\n\nEstado: !`git status --short`\nDiff: !`git diff --stat | head`\nUsa $ARGUMENTS y luego haz git commit.\n";
  const r = commandOcToClaude(oc, { disableModelInvocation: true });
  const meta = metaOf(splitFrontmatter(r.text).entries);
  assert.equal(meta.agent, undefined);
  assert.equal(meta["argument-hint"], "[argumentos]");
  assert.equal(meta["allowed-tools"], "Bash(git status:*)");
  assert.equal(meta["disable-model-invocation"], "true");
  assert.equal(r.notes.length, 1, "la inyección con tubería se reporta");
  assert.ok(r.sideEffects);
  assert.equal(splitFrontmatter(r.text).body, splitFrontmatter(oc).body, "el cuerpo no cambia");
});

test("convert: Claude → OpenCode conserva claves propias del destino", () => {
  const cl = "---\ndescription: X\nallowed-tools: \"Bash(git status:*)\"\n---\n\nCuerpo\n";
  const existing = "---\ndescription: viejo\nagent: build\n---\n\nViejo\n";
  const r = commandClaudeToOc(cl, { existing });
  const meta = metaOf(splitFrontmatter(r.text).entries);
  assert.equal(meta["allowed-tools"], undefined);
  assert.equal(meta.agent, "build");
  assert.equal(r.losses.length, 1);
});

test("convert: agente md → toml → md conserva nombre, descripción e instrucciones", () => {
  const md = "---\nname: reviewer\ndescription: \"Revisa: código\"\ntools: Read, Grep\n---\n\nRevisa el diff.\nUsa 'comillas'.\n";
  const a = agentFromMarkdown(md, "reviewer");
  assert.deepEqual(a.extras, ["tools"]);
  const toml = agentToToml(a);
  const back = agentFromToml(toml, "x");
  assert.equal(back.name, "reviewer");
  assert.equal(back.description, "Revisa: código");
  assert.equal(back.instructions, a.instructions);
  assert.match(agentToMarkdown(back, "cl"), /^---\nname: reviewer\ndescription: "Revisa: código"\n---\n/);
  const tricky = agentToToml({ ...a, instructions: "Usa ''' y \\n literal" });
  assert.equal(agentFromToml(tricky, "x").instructions, "Usa ''' y \\n literal");
});

test("diff: lado a lado empareja cambios y colapsa contexto", () => {
  const a = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].join("\n");
  const b = ["a", "b", "c", "d", "E", "f", "g", "h", "i", "j", "k"].join("\n");
  const rows = sideBySide(diffLines(a, b));
  assert.deepEqual(rows.filter((r) => r.type !== "same").map((r) => r.type), ["change", "add"]);
  assert.deepEqual(diffStats(rows), { added: 2, removed: 1, changed: true });
  assert.ok(collapse(rows, 1).some((r) => r.gap));
});

test("links: parseDoctor y parseActionOutput", () => {
  const rows = parseDoctor("OK C:\\Users\\a\\.codex\\AGENTS.md -> AGENTS.md\nWARN C:\\Users\\a\\.claude\\skills\\x (missing; origen esperado: opencode/skills/x)\nWARN C:/x/skills (enlace antiguo; reinstalar para migrar)");
  assert.deepEqual(rows.map((r) => r.state), ["linked", "missing", "aviso"]);
  assert.equal(rows[0].target, "C:/Users/a/.codex/AGENTS.md");
  assert.equal(rows[1].source, "opencode/skills/x");
  const lines = parseActionOutput("would-link C:\\a\\b (real; reemplazo sin respaldo)\nOK C:\\a\\c");
  assert.deepEqual(lines.map((l) => [l.verb, l.detail]), [["would-link", "real; reemplazo sin respaldo"], ["OK", ""]]);
});

test("git: parseStatusZ, mensaje sugerido y commit por stdin", () => {
  const st = parseStatusZ("## main...origin/main [ahead 1, behind 2]\0 M claude/settings.json\0?? opencode/skills/nueva/SKILL.md\0R  b.md\0a.md\0");
  assert.equal(st.branch, "main");
  assert.equal(st.upstream, "origin/main");
  assert.equal(st.ahead, 1);
  assert.equal(st.behind, 2);
  assert.deepEqual(st.files.map((f) => [f.label, f.path, f.orig]), [["modificado", "claude/settings.json", null], ["nuevo", "opencode/skills/nueva/SKILL.md", null], ["renombrado", "b.md", "a.md"]]);
  assert.equal(suggestMessage(["opencode/skills/a/SKILL.md", "codex/skills/a/SKILL.md"]), "feat(skills): sincroniza a");
  assert.equal(suggestMessage(["claude/settings.json"]), "chore(config): actualiza settings.json");
  const [add, commit] = commitOps("R", ["x y.md"], "feat: algo");
  assert.deepEqual(add.args.slice(-2), ["--", "x y.md"]);
  assert.equal(commit.input, "feat: algo\n");
});

test("git: stagePaths omite borrados preparados y el origen de renombrados preparados", () => {
  const f = (x, y, path, orig = null) => ({ x, y, path, orig });
  assert.deepEqual(stagePaths([f("D", " ", "a.md"), f(" ", "D", "b.md"), f("M", " ", "c.md"), f("?", "?", "d.md")]), ["b.md", "c.md", "d.md"]);
  assert.deepEqual(stagePaths([f("R", " ", "nuevo.md", "viejo.md")]), ["nuevo.md"]);
  assert.deepEqual(stagePaths([f("C", " ", "copia.md", "origen.md")]), ["copia.md", "origen.md"]);
  assert.deepEqual(stagePaths([f("D", " ", "a.md")]), []);
  const ops = commitOps("R", [], "chore: borra");
  assert.equal(ops.length, 1);
  assert.ok(ops[0].args.includes("commit"));
});

const files = (obj) => new Map(Object.entries(obj));
function fakeScan() {
  const md = (body, meta = "") => ({ path: "p", text: `---\n${meta}---\n${body}`, meta: {}, body, bodyHash: body });
  return {
    oc: new Map([
      ["same", { path: "R/opencode/skills/same", digest: "1", files: files({ "SKILL.md": "h1" }), description: "d" }],
      ["diff", { path: "R/opencode/skills/diff", digest: "2", files: files({ "SKILL.md": "a", "ref.md": "r" }), description: "d" }],
      ["solo", { path: "R/opencode/skills/solo", digest: "3", files: files({ "SKILL.md": "s" }), description: "d" }],
    ]),
    cx: new Map([
      ["same", { path: "R/codex/skills/same", digest: "1", files: files({ "SKILL.md": "h1" }), description: "d" }],
      ["diff", { path: "R/codex/skills/diff", digest: "9", files: files({ "SKILL.md": "b", "extra.md": "e" }), description: "d" }],
    ]),
    ocCmd: new Map([["push-cloud", md("Usa la skill `diff` ahora")], ["commit", md("x")], ["solo", md("lógica propia")]]),
    clCmd: new Map([["commit", md("x")]]),
    ocAg: new Map(), cxAg: new Map(), clAg: new Map(),
  };
}

test("rules: clasifica skills, comandos y enlaces", () => {
  const doctor = { rows: [
    { state: "linked", target: "H/.claude/skills/same", source: "opencode/skills/same" },
    { state: "linked", target: "H/.claude/skills/diff", source: "opencode/skills/diff" },
    { state: "missing", target: "H/.claude/skills/solo", source: "opencode/skills/solo" },
    { state: "linked", target: "H/.claude/settings.json", source: "claude/settings.json" },
  ] };
  const m = buildModel({ scan: fakeScan(), doctor, git: { files: [{ path: "claude/settings.json" }] }, cfg: {} });
  const by = (list) => Object.fromEntries(list.map((x) => [x.name, x]));
  const s = by(m.skills);
  assert.equal(s.same.severity, "ok");
  assert.equal(s.diff.issue, "different");
  assert.equal(s.solo.issue, "only-oc");
  assert.equal(s.solo.severity, "bad", "falta en Codex y sin enlace");
  const c = by(m.commands);
  assert.equal(c["push-cloud"].issue, "wrapper");
  assert.equal(c.commit.issue, "equal");
  assert.equal(c.solo.issue, "only-oc");
  assert.equal(m.config[0].modified, true);
  assert.equal(missingCreatable(m).length, 2);
  assert.equal(wrapperOf("usa la skill dotfiles", ["dotfiles", "files"]), "dotfiles");
  const m2 = buildModel({ scan: fakeScan(), doctor, git: null, cfg: { intentionalDivergences: ["skill:diff"] } });
  assert.equal(by(m2.skills).diff.severity, "info");
});

test("plans: sincronizar skill copia, reemplaza y manda sobrantes a la papelera", () => {
  const m = buildModel({ scan: fakeScan(), doctor: null, git: null });
  const item = m.skills.find((x) => x.name === "diff");
  const plan = planSkillSync(item, "oc", "R");
  assert.deepEqual(plan.ops.map((o) => [o.verb, o.rel]), [["replace", "diff/SKILL.md"], ["create", "diff/ref.md"], ["trash", "diff/extra.md"]]);
  assert.equal(plan.ops[0].from, "R/opencode/skills/diff/SKILL.md");
  assert.equal(plan.ops[0].path, "R/codex/skills/diff/SKILL.md");
  assert.equal(summarize(plan).text, "Crear 1, reemplazar 1, mover a papelera 1");
});

test("plans: comandos, agentes y creación", () => {
  const item = { name: "c", oc: { text: "---\ndescription: d\nagent: build\n---\n\n$ARGUMENTS\n" }, cl: null };
  const p = planCommandSync(item, "oc", "R");
  assert.equal(p.ops[0].verb, "create");
  assert.equal(p.ops[0].path, "R/claude/commands/c.md");
  const ag = { name: "a", oc: { text: "---\ndescription: d\npermission: x\n---\n\nHaz algo\n" }, cx: null, cl: null };
  const pa = planAgentSync(ag, "oc", ["cx", "cl"], "R");
  assert.deepEqual(pa.ops.map((o) => o.path), ["R/codex/agents/a.toml", "R/claude/agents/a.md"]);
  assert.equal(pa.critical, true);
  const pc = planCreate({ type: "skill", name: "nueva", description: "Hace algo", body: "", targets: ["oc", "cx"] }, "R");
  assert.deepEqual(pc.ops.map((o) => o.rel), ["opencode/skills/nueva/SKILL.md", "codex/skills/nueva/SKILL.md"]);
  assert.match(pc.ops[0].text, /^---\nname: nueva\ndescription: Hace algo\n---/);
});

/* ---------- conversión entre harness: los cuatro huecos ---------- */

test("convert: descripciones YAML en bloque (>-, |) se leen completas", () => {
  const folded = "---\nname: a\ndescription: >-\n  Primera línea\n  segunda línea\ntools: Read\n---\n\nCuerpo\n";
  assert.equal(metaOf(splitFrontmatter(folded).entries).description, "Primera línea segunda línea");
  const literal = "---\nname: a\ndescription: |\n  Uno\n  Dos\n---\n\nCuerpo\n";
  assert.equal(metaOf(splitFrontmatter(literal).entries).description, "Uno\nDos");
  const a = agentFromMarkdown(folded, "a");
  assert.equal(a.description, "Primera línea segunda línea");
  const toml = agentToToml(a);
  assert.equal(agentFromToml(toml, "x").description, "Primera línea segunda línea");
});

test("convert: reemplazar un agente .md conserva las claves propias del destino", () => {
  const src = agentFromMarkdown("---\nname: r\ndescription: Nueva\n---\n\nInstrucciones nuevas\n", "r");
  const existing = "---\nname: r\ndescription: Vieja\nmodel: sonnet\ncolor: blue\ntools: Read, Grep\n---\n\nViejo\n";
  const out = agentToMarkdown(src, "cl", existing);
  const meta = metaOf(splitFrontmatter(out).entries);
  assert.equal(meta.description, "Nueva");
  assert.equal(meta.model, "sonnet");
  assert.equal(meta.color, "blue");
  assert.equal(meta.tools, "Read, Grep");
  assert.deepEqual(agentKeptKeys(existing, false), ["model", "color", "tools"]);
  assert.match(out, /Instrucciones nuevas/);
});

test("convert: reemplazar un agente .toml conserva claves y tablas del destino, aunque las instrucciones tengan líneas con «[»", () => {
  const existing = [
    'name = "r"', 'description = "Vieja"', "developer_instructions = '''", "[ ] tarea pendiente", "[enlace](http://x)", "'''",
    'model = "gpt-5"', 'sandbox_mode = "read-only"', "", "[mcp_servers.docs]", 'command = "docs"', "",
  ].join("\n");
  const parsed = tomlStatements(existing);
  assert.deepEqual(parsed.statements.map((s) => s.key), ["name", "description", "developer_instructions", "model", "sandbox_mode"]);
  assert.match(parsed.tail, /^\[mcp_servers\.docs\]/);
  const out = agentToToml({ name: "r", description: "Nueva", instructions: "Hola", extras: [] }, existing);
  const back = agentFromToml(out, "x");
  assert.equal(back.description, "Nueva");
  assert.equal(back.instructions, "Hola");
  assert.ok(back.extras.includes("model") && back.extras.includes("sandbox_mode") && back.extras.includes("mcp_servers"));
  assert.deepEqual(validateOutput("agent-toml", out), []);
  assert.deepEqual(agentKeptKeys(existing, true).sort(), ["mcp_servers", "model", "sandbox_mode"]);
});

test("convert: skills con claves de Claude avisan al llevarlas a Codex", () => {
  const skill = "---\nname: s\ndescription: d\nallowed-tools: Bash(git status:*)\n---\n\nUsa $ARGUMENTS y !`git status`\n";
  const w = checkSkillCompat(skill, "cx");
  assert.equal(w.length, 3);
  assert.match(w[0], /allowed-tools/);
  assert.deepEqual(checkSkillCompat(skill, "oc"), [], "OpenCode ignora lo que no conoce");
  assert.deepEqual(checkSkillCompat("---\nname: s\ndescription: d\n---\n\nTexto\n", "cx"), []);
});

test("convert: validateOutput detecta archivos inválidos", () => {
  assert.deepEqual(validateOutput("agent-md-cl", "---\nname: a\ndescription: d\n---\n\nCuerpo\n"), []);
  assert.ok(validateOutput("agent-md-cl", "---\ndescription: d\n---\n\nCuerpo\n").some((p) => /name/.test(p)));
  assert.ok(validateOutput("agent-md-cl", "---\nname: a:b\ndescription: d\n---\n\nCuerpo\n").some((p) => /«:»/.test(p)));
  assert.ok(validateOutput("agent-md-oc", "---\ndescription: d\n\nsin cerrar").some((p) => /no se cierra/.test(p)));
  assert.ok(validateOutput("agent-md-oc", "---\nname: a\n---\n\nCuerpo\n").some((p) => /description/.test(p)));
  assert.ok(validateOutput("agent-toml", 'name = "a"\ndescription = "d"\n').some((p) => /developer_instructions/.test(p)));
  assert.ok(validateOutput("agent-toml", "name = \"a\"\ndescription = \"d\"\ndeveloper_instructions = '''\nabierta\n").some((p) => /sin cerrar/.test(p)));
  assert.deepEqual(validateOutput("command", "Solo cuerpo, sin frontmatter\n"), []);
  assert.ok(validateOutput("command", "").length);
});

test("convert: criticalKeysIn detecta permisos y herramientas", () => {
  assert.deepEqual(criticalKeysIn("agent-md-cl", "---\nname: a\ndescription: d\ntools: Read\nmodel: x\n---\n\nc\n"), ["tools"]);
  assert.deepEqual(criticalKeysIn("agent-toml", 'name = "a"\nsandbox_mode = "x"\n\n[mcp_servers.s]\ncommand = "c"\n'), ["sandbox_mode", "mcp_servers"]);
});

test("plans: sincronizar un agente conserva el destino, avisa y bloquea si el resultado no es válido", () => {
  const ag = {
    name: "a",
    oc: { text: "---\ndescription: Nueva\n---\n\nHaz algo\n" },
    cl: { text: "---\nname: a\ndescription: Vieja\nmodel: sonnet\n---\n\nViejo\n" },
    cx: null,
  };
  const p = planAgentSync(ag, "oc", ["cl"], "R");
  assert.match(p.ops[0].text, /model: sonnet/);
  assert.ok(p.notes.some((n) => /«model»/.test(n)));
  assert.equal(p.blocked, undefined);
  assert.equal(p.adapt.length, 1);
  const bad = planAgentSync({ name: "b", oc: { text: "---\nmodel: x\n---\n\n\n" }, cx: null, cl: null }, "oc", ["cx"], "R");
  assert.equal(bad.blocked, true);
  assert.ok(bad.errors.length >= 2);
});

test("plans: sincronizar una skill hacia Codex avisa de claves no admitidas", () => {
  const m = buildModel({ scan: fakeScan(), doctor: null, git: null });
  const item = m.skills.find((x) => x.name === "diff");
  const skillText = "---\nname: diff\ndescription: d\nallowed-tools: Bash(git:*)\n---\n\nCuerpo\n";
  const plan = planSkillSync(item, "oc", "R", { skillText });
  assert.ok(plan.warnings.some((w) => /allowed-tools/.test(w)));
  assert.equal(plan.adapt[0].opIndex, plan.ops.findIndex((o) => o.rel === "diff/SKILL.md"));
  assert.equal(planSkillSync(item, "oc", "R").adapt.length, 0, "sin texto no hay nada que adaptar");
});

test("ai: aiOptions traduce modelo y esfuerzo a opciones de sample", () => {
  assert.deepEqual(aiOptions(), { modelTier: "default" });
  assert.deepEqual(aiOptions({ model: "auto", effort: "" }), { modelTier: "default" });
  assert.deepEqual(aiOptions({ model: "claude-haiku-5-5", effort: "low" }), { modelTier: "quick", model: "claude-haiku-5-5", effort: "low" });
  assert.deepEqual(aiOptions({ model: "claude-sonnet-5-5", effort: "medium" }), { modelTier: "default", model: "claude-sonnet-5-5", effort: "medium" });
  assert.deepEqual(aiOptions({ model: "claude-opus-5-5", effort: "high" }), { modelTier: "complex", model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(aiOptions({ model: "claude-fable-5-2" }), { modelTier: "complex", model: "claude-fable-5-2" });
  assert.deepEqual(aiOptions({ model: "inventado", effort: "extremo" }), { modelTier: "default" }, "valores desconocidos se ignoran");
  assert.ok(MODELS.every((m) => ["quick", "default", "complex"].includes(m.tier)));
});

test("ai: parseJsonReply tolera vallas y texto alrededor", () => {
  const obj = { text: "---\nname: a\n---\nx", notes: ["n"] };
  assert.deepEqual(parseJsonReply(JSON.stringify(obj)), obj);
  assert.deepEqual(parseJsonReply("```json\n" + JSON.stringify(obj) + "\n```"), obj);
  assert.deepEqual(parseJsonReply("Aquí está:\n" + JSON.stringify(obj) + "\nListo."), obj);
  assert.equal(parseJsonReply("sin json"), null);
  assert.equal(parseJsonReply('{"text": "cortado'), null);
  assert.equal(parseJsonReply(""), null);
});

test("git: todo se trabaja y se publica en main, sin crear ramas", () => {
  assert.equal(WORK_BRANCH, "main");
  assert.deepEqual(branchPolicy({ branch: "main" }), { ok: true, message: "" });
  assert.equal(branchPolicy(null).ok, true);
  const feat = branchPolicy({ branch: "feat/x" });
  assert.equal(feat.ok, false);
  assert.match(feat.message, /feat\/x/);
  assert.match(feat.message, /git switch main/);
  assert.equal(branchPolicy({ branch: "HEAD (no branch)" }).ok, false);
  assert.match(branchPolicy(parseStatusZ("## HEAD (no branch)\0")).message, /desacoplado/);
  // Aunque la rama activa sea otra, el push apunta siempre a origin main.
  assert.deepEqual(pushOp("R", { branch: "feat/x", upstream: "origin/feat/x" }).args.slice(-3), ["-u", "origin", "main"]);
  assert.equal(pushOp("R").label, "git push origin main");
});

test("rescue: checkStep acepta la lista cerrada y rechaza el resto", () => {
  const git = (...args) => checkStep({ kind: "git", args });
  assert.equal(git("pull", "--rebase").risk, "safe");
  assert.equal(git("rebase", "origin/main").risk, "safe");
  assert.equal(git("switch", "main").risk, "safe");
  assert.equal(git("reset", "--hard", "origin/main").risk, "destructive");
  assert.equal(git("log", "--oneline", "origin/main..HEAD").risk, "read");
  for (const bad of [
    ["branch", "-D", "main"], ["checkout", "-b", "x"], ["switch", "-c", "x"], ["switch", "otra"], ["tag", "v1"],
    ["push", "--force"], ["commit", "-m", "x"], ["clean", "-fdx"], ["config", "core.x", "y"], ["-c", "x=y", "status"],
    ["reset", "--hard", "HEAD~3"], ["rebase", "--exec", "calc"], ["pull", "--rebase", "evil"], ["log", "$(calc)"], ["status", "; calc"],
  ]) assert.equal(git(...bad).ok, false, bad.join(" "));
  assert.equal(checkStep({ kind: "git", args: "rebase" }).ok, false);
  assert.equal(checkStep({ kind: "shell", args: ["ls"] }).ok, false);
  assert.equal(checkStep({ kind: "push" }).ok, true);
  assert.equal(checkStep({ kind: "install" }).risk, "safe");
  assert.equal(checkStep({ kind: "install-pwsh" }, { platform: "win32" }).risk, "install");
  assert.equal(checkStep({ kind: "install-pwsh" }, { platform: "linux" }).ok, false);
  const inst = buildRescuePlan({ steps: [{ kind: "install-pwsh", args: ["evil"] }] }, {}, "R", "win32");
  assert.deepEqual(inst.ops[0].args.slice(0, 4), ["install", "--id", "Microsoft.PowerShell", "-e"]);
  assert.ok(!inst.ops[0].args.includes("evil"));
});

test("rescue: buildRescuePlan omite lecturas, marca lo destructivo y lista lo que se pierde", () => {
  const snapshot = { local: [{ hash: "abc1234", subject: "feat: x" }], cherry: "+ abc1234 feat: x", dirty: [{ status: "M", path: "a.md" }, { status: "??", path: "n.md" }] };
  const reply = {
    diagnosis: "divergió",
    steps: [
      { kind: "git", args: ["fetch", "--prune"], why: "actualizar" },
      { kind: "git", args: ["reset", "--hard", "origin/main"], why: "alinear" },
      { kind: "git", args: ["branch", "-D", "x"], why: "mal" },
    ],
  };
  const plan = buildRescuePlan(reply, snapshot, "R");
  assert.equal(plan.ops.length, 1);
  assert.deepEqual(plan.ops[0].args.slice(-3), ["reset", "--hard", "origin/main"]);
  assert.ok(plan.ops[0].args.includes("core.editor=true"));
  assert.equal(plan.critical, true);
  assert.ok(plan.ackText);
  assert.ok(plan.warnings.some((w) => /abc1234/.test(w)) && plan.warnings.some((w) => /a\.md/.test(w)) && !plan.warnings.some((w) => /n\.md/.test(w)));
  assert.equal(plan.steps.filter((s) => !s.ok).length, 1);
  const safe = buildRescuePlan({ steps: [{ kind: "git", args: ["rebase", "origin/main"] }] }, snapshot, "R");
  assert.equal(safe.critical, false);
  const many = buildRescuePlan({ steps: Array.from({ length: MAX_STEPS + 3 }, () => ({ kind: "git", args: ["pull", "--rebase"] })) }, snapshot, "R");
  assert.equal(many.steps.length, MAX_STEPS);
  assert.deepEqual(buildRescuePlan(null, null, "R").ops, []);
});

test("rescue: isDiverged y el prompt trata el contexto como datos y acota su tamaño", () => {
  assert.equal(isDiverged({ ahead: 2, behind: 3 }), true);
  assert.equal(isDiverged({ ahead: 0, behind: 3 }), false);
  assert.equal(isDiverged(null), false);
  const prompt = buildRescuePrompt({ failure: { title: "t", error: "x".repeat(10000) }, snapshot: { status: "y".repeat(10000), local: [], remote: [], dirty: [] }, platform: "win32" });
  assert.match(prompt, /DATOS/);
  assert.match(prompt, /solo en la rama main/);
  assert.ok(prompt.length < 12000);
});

test("conflictos: bandera de checkout según rebase o merge, y plan de resolución", () => {
  // En un rebase «ours» es GitHub y «theirs» tu commit; en un merge es al revés.
  assert.equal(checkoutFlag("rebase", "remote"), "--ours");
  assert.equal(checkoutFlag("rebase", "local"), "--theirs");
  assert.equal(checkoutFlag("merge", "local"), "--ours");
  assert.equal(checkoutFlag("merge", "remote"), "--theirs");

  const plan = buildResolutionPlan("rebase", "F:/repo", [{ path: "claude/settings.json", side: "remote" }]);
  assert.deepEqual(plan.ops.slice(0, 2).map((o) => o.args.slice(2)), [
    ["checkout", "--ours", "--", "claude/settings.json"],
    ["add", "--", "claude/settings.json"],
  ]);
  assert.deepEqual(plan.ops[2].args.slice(-2), ["rebase", "--continue"]);
  assert.ok(plan.ops[2].args.includes("core.editor=true"));
  assert.throws(() => buildResolutionPlan("rebase", "F:/repo", [{ path: "a", side: "otra" }]), /elegir/);
  assert.throws(() => buildResolutionPlan(null, "F:/repo", [{ path: "a", side: "local" }]), /rebase ni un merge/);
  assert.throws(() => buildResolutionPlan("merge", "F:/repo", []), /No hay archivos/);
  // Sin rebase ni merge en curso (p. ej. tras un stash pop) solo se marcan como resueltos: no hay nada que continuar.
  const other = buildResolutionPlan("other", "F:/repo", [{ path: "a.md", side: "local" }]);
  assert.deepEqual(other.ops.map((o) => o.args.slice(2)), [["checkout", "--theirs", "--", "a.md"], ["add", "--", "a.md"]]);
  assert.deepEqual(abortOp("rebase", "F:/repo").args.slice(2), ["rebase", "--abort"]);
  assert.deepEqual(conflictFiles([{ x: "U", y: "U", path: "a" }, { x: "M", y: " ", path: "b" }, { x: "?", y: "?", path: "c" }]).map((f) => f.path), ["a"]);
});

test("rescate: edit-file solo en install.ps1, fragmento único, y exige revisar el diff", () => {
  const snap = { files: { "install.ps1": "a\nRemove-Item $T\nb\nRemove-Item $T\n", "otro.ps1": "x" }, local: [], dirty: [] };
  const first = (step) => buildRescuePlan({ steps: [step] }, snap, "F:/repo", "win32").steps[0];
  assert.equal(checkStep({ kind: "edit-file", path: "claude/settings.json", find: "a", replace: "b" }).ok, false);
  assert.equal(first({ kind: "edit-file", path: "install.ps1", find: "Remove-Item $T", replace: "x" }).ok, false); // aparece dos veces
  assert.equal(first({ kind: "edit-file", path: "install.ps1", find: "no existe", replace: "x" }).ok, false);
  assert.equal(first({ kind: "edit-file", path: "install.ps1", find: "", replace: "x" }).ok, false);
  const plan = buildRescuePlan({ steps: [{ kind: "edit-file", path: "install.ps1", find: "a\nRemove-Item $T\nb", replace: "a\nB\nb" }] }, snap, "F:/repo", "win32");
  assert.equal(plan.ops.length, 1);
  assert.equal(plan.ops[0].verb, "replace");
  assert.equal(plan.ops[0].path, "F:/repo/install.ps1");
  assert.equal(plan.ops[0].text, "a\nB\nb\nRemove-Item $T\n");
  assert.equal(plan.critical, true);
  assert.match(plan.ackText, /revisado/);
  const prompt = buildRescuePrompt({ failure: { source: "install", title: "t", error: "e" }, snapshot: snap, platform: "win32" });
  assert.match(prompt, /<archivo ruta="install\.ps1">/);
  assert.doesNotMatch(prompt, /otro\.ps1/);
  assert.doesNotMatch(buildRescuePrompt({ failure: { source: "diverged", title: "t", error: "e" }, snapshot: snap, platform: "win32" }), /<archivo /);
});

test("rescate: remove-link solo dentro de las carpetas que enlaza install.ps1", () => {
  const home = "C:/Users/ana";
  const ok = (path) => checkStep({ kind: "remove-link", path }, { home }).ok;
  assert.equal(ok("C:\\Users\\ana\\AppData\\Roaming\\herdr\\config.toml"), true);
  assert.equal(ok("C:/Users/ana/AppData/Roaming/herdr"), true);
  assert.equal(ok("c:/users/ANA/.claude/agents"), true);
  assert.equal(ok("C:/Users/ana/.config/opencode/skills/x"), true);
  assert.equal(ok("C:/Users/ana"), false);
  assert.equal(ok("C:/Users/ana/Documents/tesis.docx"), false);
  assert.equal(ok("C:/Users/ana/.claude/../Documents"), false);
  assert.equal(ok("C:/Users/otra/.claude/x"), false);
  assert.equal(checkStep({ kind: "remove-link", path: "C:/Users/ana/.claude/x" }).ok, false); // sin home no se acepta
  const plan = buildRescuePlan({ steps: [{ kind: "remove-link", path: "C:\\Users\\ana\\AppData\\Roaming\\herdr\\config.toml" }, { kind: "install" }] }, { home, local: [], dirty: [] }, "F:/repo", "win32");
  assert.equal(plan.ops[0].verb, "removeLink");
  assert.equal(plan.ops[0].path, "C:/Users/ana/AppData/Roaming/herdr/config.toml");
  assert.equal(plan.ops.length, 2);
});

test("descartar: lo modificado vuelve a HEAD, lo nuevo va a la papelera, los conflictos se omiten", () => {
  const f = (x, y, path, orig = null) => ({ x, y, path, orig, label: `${x}${y}` === "UU" ? "en conflicto" : "otro" });
  const r = discardOps("F:/repo", [f(" ", "M", "a.md"), f("?", "?", "n.md"), f("A", " ", "s.md"), f("R", " ", "nuevo.md", "viejo.md"), f("U", "U", "c.md"), f(" ", "M", "../fuera")]);
  assert.deepEqual(r.skipped, ["c.md", "../fuera"]);
  assert.deepEqual(r.lost, ["a.md", "viejo.md"]);
  assert.deepEqual(r.trashed, ["n.md", "s.md", "nuevo.md"]);
  assert.deepEqual(r.ops[0].args.slice(2), ["--literal-pathspecs", "checkout", "HEAD", "--", "a.md"]);
  assert.deepEqual(r.ops[1], { verb: "trash", path: "F:/repo/n.md", rel: "n.md" });
  assert.ok(r.ops.every((o) => o.verb === "trash" || o.args.includes("--literal-pathspecs")));
  assert.equal(r.ops.some((o) => o.args?.includes("clean") || o.args?.includes("--hard")), false);
});

test("sondeo: extrae solo rutas permitidas del texto de error", () => {
  const err = "Falló en «quitar enlace C:\\Users\\ana\\AppData\\Roaming\\herdr» (0 de 2): C:\\Users\\ana\\AppData\\Roaming\\herdr\\config.toml'. Otra: C:\\Users\\ana\\Documents\\x.txt y D:\\work\\install.ps1:117";
  assert.deepEqual(pathsInText(err, "C:/Users/ana"), ["C:/Users/ana/AppData/Roaming/herdr", "C:/Users/ana/AppData/Roaming/herdr/config.toml"]);
  assert.deepEqual(pathsInText("sin rutas", "C:/Users/ana"), []);
  const prompt = buildRescuePrompt({ failure: { source: "install", title: "t", error: "e" }, snapshot: { probes: [{ path: "C:/Users/ana/AppData/Roaming/herdr", text: "Attributes : Directory, ReparsePoint" }] }, platform: "win32" });
  assert.match(prompt, /<sondeo ruta="C:\/Users\/ana\/AppData\/Roaming\/herdr">/);
});

test("ops: el error de punto de montaje en AppData indica ejecutar desde la terminal", () => {
  const op = { file: "pwsh", args: ["-NoProfile", "-File", "D:/mi clon/install.ps1"] };
  const msg = explainRunError("el nombre tiene al menos un punto de montaje: 'C:\\Users\\a\\AppData\\Roaming\\herdr\\config.toml'", op);
  assert.match(msg, /fuera de la app/);
  assert.match(msg, /pwsh -NoProfile -File "D:\/mi clon\/install\.ps1"/);
  assert.equal(explainRunError("otro error", op), "otro error");
  assert.equal(explainRunError("punto de montaje en C:/x", op), "punto de montaje en C:/x");
});

test("enlaces: el destino a omitir se deduce de la ruta que cita el error, no es siempre herdr", () => {
  const rows = [
    { state: "linked", target: "C:/Users/ana/.claude/settings.json", source: "claude/settings.json" },
    { state: "missing", target: "C:/Users/ana/AppData/Roaming/herdr/config.toml", source: "herdr/config.toml" },
    { state: "missing", target: "C:/Users/ana/AppData/Local/oh-my-posh/themes/jandedobbeleer.omp.json", source: "powershell/themes/jandedobbeleer.omp.json" },
  ];
  const tema = "Error en la operación de creación porque el nombre tiene al menos un punto de montaje: 'C:\\Users\\ana\\AppData\\Local\\oh-my-posh\\themes\\jandedobbeleer.omp.json'.";
  assert.deepEqual(appDataSourcesIn(tema, rows), ["powershell/themes/jandedobbeleer.omp.json"]);
  assert.deepEqual(appDataSourcesIn(tema.replace("Local\\oh-my-posh\\themes\\jandedobbeleer.omp.json", "Roaming\\herdr\\config.toml"), rows), ["herdr/config.toml"]);
  assert.deepEqual(appDataSourcesIn("punto de montaje: 'C:\\Users\\ana\\AppData\\Local\\otro\\x.json'", rows), []);
  assert.deepEqual(appDataSourcesIn("otro error en AppData/Roaming/herdr/config.toml", rows), []);
  assert.equal(sourceLabel("herdr/config.toml"), "herdr");
  assert.equal(sourceLabel("powershell/themes/jandedobbeleer.omp.json"), "jandedobbeleer.omp.json");
});

test("enlaces: -Skip solo cuando hay destinos omitidos y solo con caracteres seguros", () => {
  setSkip([]);
  assert.deepEqual(pwshArgs("F:/repo", ["-Doctor"]), ["-NoProfile", "-File", "F:/repo/install.ps1", "-Doctor"]);
  setSkip(["herdr/config.toml", "x; rm -rf /", "herdr/config.toml"]);
  assert.deepEqual(getSkip(), ["herdr/config.toml"]);
  assert.deepEqual(pwshArgs("F:/repo"), ["-NoProfile", "-File", "F:/repo/install.ps1"]); // un install.ps1 sin -Skip no recibe el parámetro
  setSkipSupported(true);
  assert.deepEqual(pwshArgs("F:/repo"), ["-NoProfile", "-File", "F:/repo/install.ps1", "-Skip", "herdr/config.toml"]);
  assert.deepEqual(withoutSkipped([{ source: "herdr/config.toml" }, { source: "claude/agents" }]), [{ source: "claude/agents" }]);
  setSkip([]);
  setSkipSupported(false);
});

test("enlaces: solo las operaciones de install.ps1 se ejecutan fuera del proceso de la app", () => {
  assert.equal(isInstallOp({ file: "pwsh", args: ["-NoProfile", "-File", "F:/repo/install.ps1"] }), true);
  assert.equal(isInstallOp({ file: "pwsh", args: ["-NoProfile", "-Command", "Get-Date"] }), false);
  assert.equal(isInstallOp({ file: "git", args: ["pull"] }), false);
});

test("util: stripAnsi quita los colores de PowerShell", () => {
  assert.equal(stripAnsi("\u001b[31;1mRemove-Item: \u001b[0mfallo"), "Remove-Item: fallo");
});

test("deps: modules.json solo deja pasar nombres y versiones seguros", () => {
  const { mods, warnings } = parseModules(JSON.stringify([
    { name: "posh-git", version: "1.1.0" }, { name: "x; calc", version: "1.0.0" }, { name: "z", version: "1.1.14 -Force" }, { name: "ok", version: 3 }, null,
  ]));
  assert.deepEqual(mods, [{ kind: "module", name: "posh-git", version: "1.1.0" }]);
  assert.equal(warnings.length, 4);
  assert.match(parseModules("no es json").warnings[0], /JSON/);
  assert.match(parseModules("{}").warnings[0], /lista/);
});

test("deps: estado ok, missing y version-mismatch", () => {
  const mod = { kind: "module", name: "z", version: "1.1.14" };
  assert.equal(depState(mod, ["1.1.14"]), "ok");
  assert.equal(depState(mod, ["1.0.0", "1.1.14"]), "ok");
  assert.equal(depState(mod, ["1.0.0"]), "version-mismatch");
  assert.equal(depState(mod, []), "missing");
  assert.equal(depState(OH_MY_POSH, ["24.0.0"]), "ok");
  assert.equal(depState(OH_MY_POSH, undefined), "missing");
});

test("deps: el informe del script se une con la lista de dependencias", () => {
  const mods = [{ kind: "module", name: "posh-git", version: "1.1.0" }, { kind: "module", name: "z", version: "1.1.14" }];
  const out = 'ruido\n{"modules":{"posh-git":"1.1.0","z":["1.0.0"]},"omp":[]}\n';
  const r = parseDepsReport(out, mods);
  assert.deepEqual(r.map((d) => [d.name, d.state]), [["oh-my-posh", "missing"], ["posh-git", "ok"], ["z", "version-mismatch"]]);
  assert.throws(() => parseDepsReport("sin json", mods), /no devolvió datos/);
  assert.ok(depsCheckScript(mods).includes("@('posh-git','z')"));
});

test("deps: comandos de instalación fijos y validados", () => {
  assert.equal(depCommand({ kind: "module", name: "posh-git", version: "1.1.0" }), "Install-Module posh-git -RequiredVersion 1.1.0 -Scope CurrentUser -Force");
  assert.match(depCommand(OH_MY_POSH), /^winget install JanDeDobbeleer\.OhMyPosh -s winget /);
  assert.throws(() => depCommand({ kind: "module", name: "x; calc", version: "1.0.0" }), /no válido/);
  assert.throws(() => depCommand({ kind: "winget", id: "Otro.Paquete" }), /no permitido/);
});

test("deps: errores de red de winget y PSGallery traen la alternativa manual", () => {
  assert.match(explainDepsError("Error 0x80072eff: no se pudo conectar"), /Alternativa manual[\s\S]*\.msix/);
  assert.match(explainDepsError("winget : The term 'winget' is not recognized"), /Instalador de aplicación/);
  assert.match(explainDepsError("No match was found for the specified search criteria"), /PSGallery/);
  assert.equal(explainDepsError("otro error"), "otro error");
});

test("deps: planDeps solo instala lo pendiente y fuera del proceso de la app", () => {
  const items = [
    { ...OH_MY_POSH, state: "missing" }, { kind: "module", name: "posh-git", version: "1.1.0", state: "ok" },
    { kind: "module", name: "z", version: "1.1.14", state: "version-mismatch" },
  ];
  const plan = planDeps("F:/repo", items);
  assert.equal(plan.ops.length, 2);
  assert.ok(plan.ops.every((o) => o.verb === "run" && o.outside === true));
  assert.deepEqual(plan.preview.map((p) => p.target), ["oh-my-posh", "z 1.1.14"]);
});

test("fuentes: estado a partir del nombre registrado y del hash", () => {
  const base = { rel: "a.ttf", hash: "aa", registered: true };
  assert.equal(fontState({ ...base, destHash: "aa" }), "installed");
  assert.equal(fontState({ ...base, destHash: "bb" }), "outdated");
  assert.equal(fontState({ ...base, destHash: null }), "missing");
  assert.equal(fontState({ ...base, destHash: "aa", registered: false }), "missing");
  assert.equal(fontState({ rel: "x.ttf", error: "ilegible" }), "error");
  const r = parseFontsReport('[{"rel":"A/a.ttf","hash":"aa","destHash":null,"registered":false},{"rel":"b.otf","hash":"bb","destHash":"bb","registered":true}]');
  assert.deepEqual(r.map((f) => f.state), ["missing", "installed"]);
  assert.deepEqual(parseFontsReport("[]"), []);
  assert.throws(() => parseFontsReport("Alguna ruta falló"), /Alguna ruta falló/);
});

test("fuentes: planFonts pasa la ruta por argumento y solo lista lo pendiente", () => {
  const fonts = { items: [{ rel: "A/a.ttf", state: "missing" }, { rel: "b.otf", state: "installed" }, { rel: "c.ttc", state: "outdated" }] };
  const plan = planFonts("F:/repo", fonts);
  assert.deepEqual(plan.preview.map((p) => [p.label, p.target]), [["instalar", "A/a.ttf"], ["actualizar", "c.ttc"]]);
  assert.equal(plan.ops[0].verb, "create");
  assert.equal(plan.ops[0].text, FONTS_SCRIPT);
  const run = plan.ops[1];
  assert.equal(run.outside, true);
  assert.deepEqual(run.args.slice(0, 2), ["-NoProfile", "-File"]);
  assert.deepEqual(run.args.slice(3), ["-Mode", "install", "-Source", "F:/repo/powershell/fonts"]);
  assert.equal(run.args[2], plan.ops[0].path);
  assert.deepEqual(fontsArgs("C:/s.ps1", "check", "F:/mi repo").slice(-2), ["-Source", "F:/mi repo/powershell/fonts"]);
  assert.ok(!FONTS_SCRIPT.includes("F:/"), "el script no lleva rutas incrustadas");
});

test("ops: `outside` ejecuta el comando en un proceso independiente de la app", async () => {
  const calls = [];
  const host = {
    execOutside: async (f, a) => { calls.push(["outside", f]); return { code: 0, out: "", err: "" }; },
    exec: async (f) => { calls.push(["inside", f]); return { code: 0, out: "", err: "" }; },
  };
  await execute(host, { ops: [{ verb: "run", file: "pwsh", args: ["-NoProfile", "-Command", "x"], outside: true }, { verb: "run", file: "pwsh", args: ["-Command", "y"] }] });
  assert.deepEqual(calls, [["outside", "pwsh"], ["inside", "pwsh"]]);
});

test("powershell: fuentes que usa el fragmento de Windows Terminal y si están en el repo", () => {
  const frag = JSON.stringify({ profiles: { defaults: { font: { face: "MesloLGS NF" } }, list: [{ name: "PS", font: { face: "FiraCode Nerd Font Mono" } }, { name: "otro" }, { font: { face: "MesloLGS NF" } }] } });
  assert.deepEqual(wtFontFaces(frag), ["MesloLGS NF", "FiraCode Nerd Font Mono"]);
  assert.deepEqual(wtFontFaces("{}"), []);
  assert.deepEqual(wtFontFaces("no es json"), []);
  const items = [{ family: "MesloLGS NF" }, { family: "Cascadia Code & Cascadia Mono" }, { rel: "sin-familia.ttf" }];
  assert.equal(faceInRepo("meslolgs nf", items), true);
  assert.equal(faceInRepo("Cascadia Mono", items), true);
  assert.equal(faceInRepo("FiraCode Nerd Font Mono", items), false);
  assert.equal(faceInRepo("MesloLGS NF", undefined), false);
});

test("powershell: solo las filas de la auditoría con origen bajo powershell/", () => {
  const rows = [
    { state: "linked", target: "C:/u/.claude/settings.json", source: "claude/settings.json" },
    { state: "linked", target: "C:/u/Documents/PowerShell/p.ps1", source: "powershell/Microsoft.PowerShell_profile.ps1" },
    { state: "missing", target: "C:/u/AppData/Local/oh-my-posh/themes/t.json", source: "powershell/themes/t.json" },
    { state: "aviso", target: "C:/u/x", source: null },
  ];
  assert.deepEqual(psLinkRows(rows).map((r) => r.state), ["linked", "missing"]);
  assert.deepEqual(psLinkRows(undefined), []);
});

/* ---------- cfg: JSONC y TOML ---------- */
const OC_SAMPLE = `{
   "$schema": "https://opencode.ai/config.json",
   "mcp": {
      "context7": {
         "type": "remote",
         "url": "https://mcp.context7.com/mcp",
         "headers": { "CONTEXT7_API_KEY": "{env:CONTEXT7_API_KEY}" },
         "enabled": false
      },
      /* "viejo": { "type": "local", "command": ["x"] } */
  },
   "shell": "pwsh" // comentario final
}
`;

test("cfg: JSONC ignora comentarios, comas finales y llaves dentro de cadenas", () => {
  assert.equal(parseJsonc('{ "a": "x // y", /* c */ "b": [1, 2,], }').a, "x // y");
  assert.deepEqual(parseJsonc('{ "b": [1, 2,], }').b, [1, 2]);
  assert.ok(!stripJsonc('{ "a": 1 } // fin').includes("fin"));
  const m = jsoncMember(OC_SAMPLE, "mcp");
  assert.ok(OC_SAMPLE.slice(m.valStart, m.valEnd).startsWith("{") && OC_SAMPLE.slice(m.valStart, m.valEnd).endsWith("}"));
});

test("cfg: setJsoncMember reemplaza solo el miembro y conserva el resto", () => {
  const out = setJsoncMember(OC_SAMPLE, "mcp", { nuevo: { enabled: true } });
  assert.ok(out.startsWith('{\n   "$schema"'));
  assert.ok(out.includes('"shell": "pwsh" // comentario final'));
  assert.deepEqual(parseJsonc(out).mcp, { nuevo: { enabled: true } });
  assert.ok(!out.includes("viejo"));
});

test("cfg: setJsoncMember crea el miembro si falta, con coma correcta", () => {
  const out = setJsoncMember('{\n  "a": 1\n}\n', "mcp", { x: 1 });
  assert.deepEqual(parseJsonc(out), { a: 1, mcp: { x: 1 } });
  assert.deepEqual(parseJsonc(setJsoncMember("", "mcp", { x: 1 })), { mcp: { x: 1 } });
});

const CX_SAMPLE = `model = "gpt"

[features]
hooks = true

[mcp_servers.powerbi-modeling-mcp]
command = "npx"
args = ["-y", "@microsoft/powerbi-modeling-mcp@latest", "--start"]
startup_timeout_sec = 120

[mcp_servers.otro.env]
TOKEN = "abc"

[plugins."x@y"]
enabled = true
`;

test("cfg: TOML localiza tablas, entradas y caminos con comillas", () => {
  assert.deepEqual(parseTomlPath('mcp_servers."a.b".env'), ["mcp_servers", "a.b", "env"]);
  const blocks = tomlBlocks(CX_SAMPLE);
  const b = blocks.find((x) => x.path?.join(".") === "mcp_servers.powerbi-modeling-mcp");
  const entries = tomlEntries(CX_SAMPLE, b);
  assert.deepEqual(entries.map((e) => e.key), ["command", "args", "startup_timeout_sec"]);
  assert.deepEqual(parseTomlValue(entries[1].raw), ["-y", "@microsoft/powerbi-modeling-mcp@latest", "--start"]);
  assert.deepEqual(parseTomlValue('{ a = "b", c = 1 }'), { a: "b", c: 1 });
  assert.deepEqual(parseTomlValue('[\n  "a", # nota\n  "b",\n]'), ["a", "b"]);
});

test("cfg: setTomlTables sustituye o elimina una tabla con sus subtablas sin tocar el resto", () => {
  const out = setTomlTables(CX_SAMPLE, ["mcp_servers", "otro"], '[mcp_servers.otro]\ncommand = "node"');
  assert.ok(out.includes('[mcp_servers.otro]\ncommand = "node"'));
  assert.ok(!out.includes("TOKEN"));
  assert.ok(out.includes('[plugins."x@y"]') && out.includes("[features]"));
  const removed = setTomlTables(CX_SAMPLE, ["mcp_servers", "powerbi-modeling-mcp"], null);
  assert.ok(!removed.includes("powerbi") && removed.includes("[mcp_servers.otro.env]"));
  const added = setTomlTables("a = 1\n", ["mcp_servers", "n"], "[mcp_servers.n]\ncommand = \"x\"");
  assert.equal(added, 'a = 1\n\n[mcp_servers.n]\ncommand = "x"\n');
});

/* ---------- mcp ---------- */
const CL_SAMPLE = '{\n  "theme": "dark",\n  "mcpServers": {}\n}\n';

test("mcp: lee los tres formatos al mismo modelo y normaliza variables", () => {
  const oc = readMcp("oc", OC_SAMPLE).get("context7");
  assert.equal(oc.type, "http");
  assert.equal(oc.enabled, false);
  assert.equal(oc.headers.CONTEXT7_API_KEY, "${CONTEXT7_API_KEY}");
  const cx = readMcp("cx", CX_SAMPLE).get("powerbi-modeling-mcp");
  assert.deepEqual([cx.type, cx.command, cx.args[0]], ["stdio", "npx", "-y"]);
  assert.deepEqual(cx.extra.entries, [{ key: "startup_timeout_sec", raw: "120" }]);
  assert.deepEqual(readMcp("cx", CX_SAMPLE).get("otro").env, { TOKEN: "abc" });
  assert.equal(readMcp("cl", CL_SAMPLE).size, 0);
});

test("mcp: escribir y volver a leer da el mismo servidor en cada harness", () => {
  const server = { name: "demo", type: "stdio", command: "npx", args: ["-y", "demo@latest"], env: { KEY: "${KEY}", PLAIN: "v" }, url: "", headers: {}, enabled: true, extra: null };
  for (const [h, base] of [["oc", OC_SAMPLE], ["cx", CX_SAMPLE], ["cl", CL_SAMPLE]]) {
    const extra = h === "cx" ? { entries: [], tables: [] } : {};
    const text = writeMcp(h, base, "demo", { ...server, extra });
    assert.ok(sameServer(readMcp(h, text).get("demo"), server), h);
    assert.ok(!readMcp(h, writeMcp(h, text, "demo", null)).has("demo"), `${h} elimina`);
  }
  assert.ok(writeMcp("oc", OC_SAMPLE, "demo", { ...server, extra: {} }).includes("{env:KEY}"));
  const remote = { ...server, name: "r", type: "http", url: "https://x.example/mcp", headers: { Authorization: "Bearer abc" }, command: "", args: [], env: {} };
  assert.ok(sameServer(readMcp("cx", writeMcp("cx", CX_SAMPLE, "r", { ...remote, extra: { entries: [], tables: [] } })).get("r"), remote));
});

test("mcp: filas con estado por harness y diferencias con el equipo", () => {
  const a = { name: "x", type: "stdio", command: "npx", args: ["a"], env: {}, url: "", headers: {}, enabled: true, extra: null };
  const rows = mcpRows({ oc: new Map([["x", a]]), cx: new Map([["x", { ...a, args: ["b"] }]]), cl: new Map() });
  assert.deepEqual(rows[0].cells, { oc: "same", cx: "different", cl: "missing" });
  assert.equal(rows[0].attention, true);
  const diff = machineDiff({ oc: new Map([["x", a]]), cx: new Map(), cl: new Map() }, { oc: new Map([["x", { ...a, args: ["z"] }]]), cx: new Map([["n", a]]), cl: new Map() });
  assert.deepEqual(diff.map((d) => `${d.h}:${d.name}:${d.state}`), ["oc:x:different", "cx:n:new"]);
  assert.ok(sameServer(a, { ...a, enabled: false }, { ignoreEnabled: true }));
});

test("mcp: avisos de secretos, variables en Codex y Claude sin desactivar", () => {
  const s = { name: "k", type: "stdio", command: "npx", args: [], env: { API_KEY: "sk-123", REF: "${REF}" }, url: "", headers: {}, enabled: false, extra: null };
  assert.deepEqual(literalSecrets(s), ["API_KEY"]);
  assert.equal(maskValue("sk-123"), "••••••••");
  assert.equal(maskValue("${REF}"), "${REF}");
  const w = (to) => mcpWarnings(s, to, { platform: "win32" }).join("\n");
  assert.match(w("cx"), /Codex no expande/);
  assert.match(w("cl"), /no permite deshabilitar/);
  assert.match(w("cl"), /cmd \/c npx/);
  assert.match(w("oc"), /en claro/);
});

test("mcp: texto del formulario ⇄ modelo y validación", () => {
  assert.deepEqual(parseCommandLine('npx -y "paquete con espacios" \'x y\''), ["npx", "-y", "paquete con espacios", "x y"]);
  assert.equal(formatCommandLine(["npx", "a b"]), 'npx "a b"');
  assert.deepEqual(parseKv("A=1\nB=x=y\n\nmal", "="), { A: "1", B: "x=y" });
  assert.deepEqual(parseKv("Authorization: Bearer t", ":"), { Authorization: "Bearer t" });
  assert.equal(validateServer({ name: "ok", type: "stdio", command: "npx" }).length, 0);
  assert.equal(validateServer({ name: "mal nombre", type: "http", url: "ftp://x" }).length, 2);
});

test("plans: planMcp escribe en los archivos del repo, avisa y bloquea resultados ilegibles", () => {
  const server = { name: "demo", type: "stdio", command: "npx", args: ["-y", "d"], env: {}, url: "", headers: {}, enabled: true, extra: null };
  const texts = { oc: OC_SAMPLE, cx: CX_SAMPLE, cl: CL_SAMPLE };
  const plan = planMcp({ repo: "F:/repo", texts, name: "demo", server, targets: ["oc", "cx", "cl"] });
  assert.deepEqual(plan.ops.map((o) => o.rel), ["opencode/opencode.jsonc", "codex/config.toml", "claude/claude.json"]);
  assert.ok(!plan.blocked);
  assert.ok(plan.warnings.some((x) => /comentarios/.test(x)));
  assert.ok(ocBlockHasComments(OC_SAMPLE));
  const bad = planMcp({ repo: "F:/repo", texts: { ...texts, cl: "{ no es json" }, name: "demo", server, targets: ["cl"] });
  assert.equal(bad.blocked, true);
  const del = planMcp({ repo: "F:/repo", texts, name: "context7", server: null, targets: ["oc"] });
  assert.ok(!del.ops[0].text.includes("context7"));
});

/* ================= Plugins, mods, hooks y permisos ================= */

test("cfg: updateJsoncMember conserva comentarios y el resto de miembros", () => {
  const src = '{\n  // modelo\n  "model": "sonnet",\n  "env": { "A": "1" }\n}\n';
  const out = updateJsoncMember(src, "env", (e) => ({ ...e, B: "2" }));
  assert.ok(out.includes("// modelo"));
  assert.deepEqual(parseJsonc(out).env, { A: "1", B: "2" });
  assert.equal(parseJsonc(out).model, "sonnet");
  assert.deepEqual(parseJsonc(updateJsoncMember('{\n  "a": 1\n}\n', "hooks", () => ({ x: 1 }))).hooks, { x: 1 });
  assert.equal(readJsoncMember(src, "nope", 5), 5);
  assert.deepEqual(parseJsonc(updateJsoncMember("", "env", () => ({ A: "1" }))), { env: { A: "1" } });
});

test("plugins: ida y vuelta en Claude Code, Codex y OpenCode conservando el resto", () => {
  const cl = '{\n  "model": "sonnet",\n  "enabledPlugins": {\n    "a@m": true\n  }\n}\n';
  let t = writePlugin("cl", cl, "b@m", { enabled: false });
  assert.deepEqual([...readPlugins("cl", t)].map(([k, v]) => [k, v.enabled]), [["a@m", true], ["b@m", false]]);
  assert.equal(parseJsonc(t).model, "sonnet");
  assert.equal(readPlugins("cl", writePlugin("cl", t, "a@m", null)).has("a@m"), false);

  const cx = 'model = "x"\n\n[plugins."a@openai-bundled"]\nenabled = true\n\n[plugins."mine@local"]\nenabled = true\nextra = 1\n\n[windows]\nsandbox = "elevated"\n';
  const m = readPlugins("cx", cx);
  assert.equal(m.get("a@openai-bundled").managed, true);
  assert.equal(m.get("mine@local").managed, false);
  t = writePlugin("cx", cx, "mine@local", { enabled: false });
  assert.equal(readPlugins("cx", t).get("mine@local").enabled, false);
  assert.match(t, /extra = 1/);
  assert.match(t, /\[windows\]\nsandbox = "elevated"/);
  t = writePlugin("cx", cx, "mine@local", null);
  assert.equal(readPlugins("cx", t).has("mine@local"), false);
  assert.equal(readPlugins("cx", t).has("a@openai-bundled"), true);

  const oc = '{\n  "plugin": [\n    "@tarquinen/opencode-dcp@latest"\n  ]\n}\n';
  t = writePlugin("oc", oc, "otro-plugin@1.0.0", { enabled: true });
  assert.deepEqual([...readPlugins("oc", t).keys()], ["@tarquinen/opencode-dcp@latest", "otro-plugin@1.0.0"]);
  assert.equal(readPlugins("oc", writePlugin("oc", t, "otro-plugin@1.0.0", null)).size, 1);
});

test("plugins: mercados github, validación y diferencias con el equipo", () => {
  const s = '{\n  "extraKnownMarketplaces": {\n    "m": { "source": { "source": "github", "repo": "o/r" } },\n    "z": { "source": { "source": "git", "url": "x" } }\n  }\n}\n';
  assert.equal(readMarketplaces(s).get("m").repo, "o/r");
  assert.equal(readMarketplaces(s).get("z").editable, false);
  let t = writeMarketplace(s, "n", "x/y");
  assert.equal(readMarketplaces(t).get("n").repo, "x/y");
  assert.equal(readMarketplaces(t).has("z"), true);
  t = writeMarketplace(t, "m", null);
  assert.equal(readMarketplaces(t).has("m"), false);
  assert.deepEqual(validatePlugin("cl", "postman@claude-plugins-official"), []);
  assert.ok(validatePlugin("cl", "sin-mercado").length);
  assert.deepEqual(validatePlugin("oc", "@tarquinen/opencode-dcp@latest"), []);
  assert.ok(validatePlugin("oc", "no valido").length);
  assert.ok(validateMarketplace("a b", "x").length === 2);
  const repo = new Map([["a@m", { id: "a@m", enabled: true, managed: false }]]);
  const machine = new Map([
    ["a@m", { id: "a@m", enabled: false, managed: false }], ["n@m", { id: "n@m", enabled: true, managed: false }], ["b@openai-bundled", { id: "b@openai-bundled", enabled: true, managed: true }],
  ]);
  assert.deepEqual(pluginDiff(repo, machine).map((d) => [d.id, d.state]), [["a@m", "different"], ["n@m", "new"]]);
});

test("mods: rutas, activar/desactivar y filas con enlace", () => {
  assert.equal(modNameOfDir("~/.claude/mods/gitflow"), "gitflow");
  assert.equal(modNameOfDir("C:\\Users\\a\\.claude\\mods\\acc\\"), "acc");
  assert.equal(modNameOfDir("~/otra/ruta"), null);
  assert.deepEqual(parseDirs(" a ; b;;"), ["a", "b"]);
  const settings = '{\n  "env": {\n    "A": "1",\n    "CLAUDE_CODE_PLUGIN_DIRS": "~/.claude/mods/gitflow"\n  }\n}\n';
  let t = setModLoaded(settings, "acc", true);
  assert.deepEqual(readModDirs(t), ["~/.claude/mods/gitflow", modDir("acc")]);
  assert.equal(parseJsonc(t).env.A, "1");
  t = setModLoaded(setModLoaded(t, "gitflow", false), "acc", false);
  assert.equal(parseJsonc(t).env.CLAUDE_CODE_PLUGIN_DIRS, undefined);
  assert.equal(parseJsonc(t).env.A, "1");
  assert.deepEqual(readModDirs("{}"), []);
  const mods = [{ name: "gitflow" }, { name: "acc" }];
  const { rows, orphans } = modRows(mods, ["~/.claude/mods/gitflow", "~/.claude/mods/viejo", "C:/x"], [{ state: "linked", source: "claude/mods/gitflow" }, { state: "missing", source: "claude/mods/acc" }]);
  assert.deepEqual(rows.map((r) => [r.name, r.loaded, r.linkState]), [["gitflow", true, "linked"], ["acc", false, "missing"]]);
  assert.deepEqual(orphans, ["~/.claude/mods/viejo", "C:/x"]);
  assert.equal(modsPending(rows), 1);
});

test("hooks: leer, añadir, editar, quitar y validar", () => {
  const text = '{\n  "model": "sonnet",\n  "hooks": {\n    "SessionStart": [\n      { "matcher": "^startup$", "hooks": [ { "type": "command", "command": "powershell -File a.ps1", "timeout": 10 } ] }\n    ]\n  }\n}\n';
  const rows = readHooks(text);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].event, rows[0].matcher, rows[0].timeout, rows[0].editable], ["SessionStart", "^startup$", 10, true]);
  const base = readHooksObject(text);
  const added = addHook(base, { event: "Stop", command: "echo fin" });
  assert.equal(readHooks(writeHooks(text, added)).length, 2);
  assert.equal(parseJsonc(writeHooks(text, added)).model, "sonnet");
  assert.equal(addHook(base, { event: "SessionStart", matcher: "^startup$", command: "echo b" }).SessionStart.length, 1);
  const edited = updateHook(base, { event: "SessionStart", gi: 0, hi: 0 }, { matcher: "", command: "echo nuevo", timeout: null });
  assert.equal(readHooks(writeHooks(text, edited))[0].command, "echo nuevo");
  assert.equal(readHooks(writeHooks(text, edited))[0].timeout, null);
  assert.deepEqual(removeHook(base, { event: "SessionStart", gi: 0, hi: 0 }), {});
  assert.equal(Object.isFrozen(base), false);
  assert.equal(readHooks(text).length, 1);
  assert.deepEqual(validateHook({ event: "Stop", command: "x", timeout: 5 }), []);
  assert.ok(validateHook({ event: "Nope", command: "x" }).length);
  assert.ok(validateHook({ event: "Stop", command: "" }).length);
  assert.ok(validateHook({ event: "Stop", command: "a\nb" }).length);
  assert.ok(validateHook({ event: "Stop", command: "x", timeout: 0 }).length);
  assert.ok(HOOK_EVENTS.includes("SessionStart") && HOOK_EVENTS.includes("PostToolBatch"));
  assert.equal(isWindowsCommand("powershell -File a.ps1"), true);
  assert.equal(isWindowsCommand("node script.js"), false);
});

test("hooks: añadir o cambiar un comando es crítico; quitar no", () => {
  const base = { Stop: [{ hooks: [{ type: "command", command: "echo a" }] }] };
  assert.equal(hooksCritical(base, addHook(base, { event: "Stop", command: "echo b" })), true);
  assert.equal(hooksCritical(base, updateHook(base, { event: "Stop", gi: 0, hi: 0 }, { command: "echo z" })), true);
  assert.equal(hooksCritical(base, removeHook(base, { event: "Stop", gi: 0, hi: 0 })), false);
  assert.equal(hooksCritical(base, base), false);
});

test("permisos: Claude Code (listas, modo, riesgo), OpenCode y Codex", () => {
  const cl = '{\n  "permissions": { "allow": ["Read"], "additionalDirectories": ["/x"] },\n  "skipDangerousModePermissionPrompt": true\n}\n';
  const p = readClPerms(cl);
  assert.deepEqual([p.allow, p.ask, p.deny, p.skipDangerousPrompt], [["Read"], [], [], true]);
  const after = { ...p, allow: [...p.allow, "Bash(npm run *)"], deny: ["Bash(rm *)"], defaultMode: "plan" };
  const t = writeClPerms(cl, after);
  assert.deepEqual(readClPerms(t).deny, ["Bash(rm *)"]);
  assert.deepEqual(parseJsonc(t).permissions.additionalDirectories, ["/x"]);
  assert.equal(parseJsonc(t).skipDangerousModePermissionPrompt, true);
  assert.equal(clPermsCritical(p, after), true);
  assert.equal(clPermsCritical(p, { ...p, deny: ["Bash(rm *)"], allow: [] }), false);
  assert.equal(clPermsCritical(p, { ...p, defaultMode: "bypassPermissions" }), true);
  assert.deepEqual(validateRule("Bash(npm run *)"), []);
  assert.deepEqual(validateRule("mcp__server__tool"), []);
  assert.ok(validateRule("no valida!").length);
  assert.equal(isBroadRule("Bash"), true);
  assert.equal(isBroadRule("Bash(npm run *)"), false);

  const oc = '{\n  "permission": {\n    "skill": { "*": "allow", "git-push-cloud": "ask" }\n  }\n}\n';
  assert.deepEqual(readOcPerms(oc).map((e) => [e.tool, e.pattern, e.action]), [["skill", "*", "allow"], ["skill", "git-push-cloud", "ask"]]);
  let u = writeOcPerm(oc, { tool: "skill", pattern: "x", action: "deny" });
  assert.equal(readOcPerms(u).find((e) => e.pattern === "x").action, "deny");
  u = writeOcPerm(u, { tool: "bash", pattern: null, action: "ask" });
  assert.equal(parseJsonc(u).permission.bash, "ask");
  assert.throws(() => writeOcPerm(u, { tool: "skill", pattern: null, action: "ask" }), /patrón/);
  assert.equal(readOcPerms(writeOcPerm(oc, { tool: "skill", pattern: "git-push-cloud", action: null })).length, 1);
  assert.ok(validateOcPerm({ tool: "bash", pattern: null, action: "maybe" }).length);

  const cx = 'approvals_reviewer = "user"\nmodel = "x"\n\n[windows]\nsandbox = "elevated"\n\n[features]\nhooks = true\n';
  assert.deepEqual(readCxPerms(cx), [{ key: "approvals_reviewer", value: "user" }, { key: "windows.sandbox", value: "elevated" }]);
});

test("planes de configuración: bloqueo, críticos y avisos", () => {
  const blocked = planCfgEdit({ repo: "F:/r", title: "t", edits: [{ rel: "a.json", before: "{}", build: () => "{}\n", verify: () => false }] });
  assert.equal(blocked.blocked, true);
  assert.equal(planCfgEdit({ repo: "F:/r", title: "t", edits: [{ rel: "a.json", before: "{}", build: () => { throw new Error("roto"); }, verify: () => true }] }).errors[0], "a.json: roto");
  assert.equal(planCfgEdit({ repo: "F:/r", title: "t", edits: [{ rel: "a.json", before: "x", build: () => "x", verify: () => true }] }).ops.length, 0);

  const settings = '{\n  "env": { "CLAUDE_CODE_PLUGIN_DIRS": "~/.claude/mods/gitflow" },\n  "hooks": {},\n  "enabledPlugins": {}\n}\n';
  const mod = planMod({ repo: "F:/r", text: settings, name: "acc", on: true });
  assert.equal(mod.blocked, undefined);
  assert.equal(mod.ops[0].rel, "claude/settings.json");
  assert.match(mod.ops[0].text, /gitflow;~\/\.claude\/mods\/acc/);

  const plug = planPlugin({ repo: "F:/r", texts: { cl: settings }, h: "cl", id: "p@m", plugin: { enabled: true } });
  assert.equal(plug.blocked, undefined);
  assert.ok(plug.warnings.some((w) => /instala/.test(w)));
  assert.equal(plug.critical, true);
  assert.equal(planPlugin({ repo: "F:/r", texts: { cl: settings }, h: "cl", id: "p@m", plugin: { enabled: false } }).critical, false);
  assert.equal(planPlugin({ repo: "F:/r", texts: { cl: settings }, h: "cl", id: "a@m", plugin: null }).critical, false);
  assert.equal(planMod({ repo: "F:/r", text: settings, name: "gitflow", on: false }).critical, false);
  assert.equal(mod.critical, true);

  const hook = planHooks({ repo: "F:/r", text: settings, next: addHook({}, { event: "Stop", command: "powershell -File x.ps1" }), title: "Añadir hook" });
  assert.equal(hook.critical, true);
  assert.ok(hook.warnings.some((w) => /Windows/.test(w)));
  const nohook = planHooks({ repo: "F:/r", text: settings, next: {}, title: "Quitar" });
  assert.equal(nohook.critical, false);

  const perms = readClPerms(settings);
  assert.equal(planClPerms({ repo: "F:/r", text: settings, after: { ...perms, allow: ["Bash"] }, title: "t" }).critical, true);
  assert.equal(planClPerms({ repo: "F:/r", text: settings, after: { ...perms, deny: ["Bash(rm *)"] }, title: "t" }).critical, false);
  const ocText = '{\n  "permission": {}\n}\n';
  assert.equal(planOcPerm({ repo: "F:/r", text: ocText, entry: { tool: "bash", pattern: null, action: "allow" }, title: "t" }).critical, true);
  assert.equal(planOcPerm({ repo: "F:/r", text: ocText, entry: { tool: "bash", pattern: "git *", action: "allow" }, title: "t" }).critical, false);
});
