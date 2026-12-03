// Cajón de detalle: diferencias lado a lado, edición y acciones de sincronización por elemento.
import { h, icon } from "./dom.js";
import { chip, mark, btn, segmented, notice, empty, diffView, HARNESS_NAME, harnessLabel } from "./components.js";
import { LINK_LABEL, linkSeverity } from "../links.js";
import { readAgent } from "../plans.js";
import { KEBAB, join } from "../util.js";

const TEXT_FILE = /\.(md|json|jsonc|toml|ya?ml|js|ps1|py|txt|svg)$/i;

/** Bloque que se rellena cuando resuelve la promesa (las lecturas son baratas). */
function lazy(load, render) {
  const box = h("div", { class: "lazy" }, h("p", { class: "muted" }, "Cargando…"));
  load().then((v) => box.replaceChildren(render(v))).catch((e) => box.replaceChildren(notice("bad", String(e.message || e))));
  return box;
}

function shell(title, kindLabel, item, body, footer, A) {
  return h("aside", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-labelledby": "drawer-title" },
    h("header", null,
      h("div", { class: "drawer-title" },
        h("span", { class: "eyebrow" }, kindLabel),
        h("h2", { id: "drawer-title" }, title),
        item ? h("div", { class: "drawer-meta" }, chip(item.severity, item.label), item.description ? h("span", { class: "muted small" }, item.description) : null) : null),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Cerrar", onclick: A.closeDetail }, icon("close", 18))),
    h("div", { class: "drawer-body" }, body),
    footer ? h("footer", null, footer) : null);
}

const tabs = (D, A, extra = []) => segmented([["diff", "Diferencias"], ["edit", "Editar"], ...extra], D.tab, (v) => A.setDrawer({ tab: v }), "Vista");

function editor(D, A, path, rel) {
  return lazy(() => A.readText(path), (original) => {
    const ta = h("textarea", { class: "editor", id: "editor", spellcheck: "false", value: D.drafts[path] ?? original ?? "", oninput: (e) => { D.drafts[path] = e.target.value; } });
    return h("div", { class: "edit-wrap" },
      h("div", { class: "edit-bar" }, h("span", { class: "mono small" }, rel),
        h("span", { class: "grow" }),
        btn("Abrir en editor externo", () => A.openPath(path), { small: true, iconName: "external" }),
        btn("Descartar", () => { delete D.drafts[path]; ta.value = original ?? ""; }, { small: true }),
        btn("Revisar y guardar", () => A.saveEdit(path, rel, ta.value, original ?? ""), { small: true, variant: "primary", iconName: "check" })),
      ta);
  });
}

/* ---------- skills ---------- */
function skillDetail(item, D, S, A) {
  const files = [...new Set([...(item.oc?.files.keys() || []), ...(item.cx?.files.keys() || [])])].sort();
  const rows = files.map((rel) => {
    const a = item.oc?.files.get(rel);
    const b = item.cx?.files.get(rel);
    return { rel, state: a && b ? (a === b ? "igual" : "distinto") : a ? "solo OpenCode" : "solo Codex" };
  }).sort((x, y) => (x.state === "igual") - (y.state === "igual"));
  const current = D.file && files.includes(D.file) ? D.file : rows[0]?.rel;
  const ocPath = (rel) => join(item.oc?.path || "", rel);
  const cxPath = (rel) => join(item.cx?.path || "", rel);

  let body;
  if (D.tab === "edit") {
    const hh = D.editH && item[D.editH] ? D.editH : item.oc ? "oc" : "cx";
    const textFiles = [...item[hh].files.keys()].filter((r) => TEXT_FILE.test(r)).sort();
    const file = D.editFile && textFiles.includes(D.editFile) ? D.editFile : textFiles.includes("SKILL.md") ? "SKILL.md" : textFiles[0];
    body = h("div", { class: "stack" }, tabs(D, A),
      h("div", { class: "row gap" },
        segmented(["oc", "cx"].filter((x) => item[x]).map((x) => [x, harnessLabel(x)]), hh, (v) => A.setDrawer({ editH: v, editFile: null }), "Copia"),
        h("select", { id: "edit-file", "aria-label": "Archivo", onchange: (e) => A.setDrawer({ editFile: e.target.value }) },
          textFiles.map((r) => h("option", { value: r, selected: r === file ? true : null }, r)))),
      file ? editor(D, A, join(item[hh].path, file), `${hh === "oc" ? "opencode" : "codex"}/skills/${item.name}/${file}`) : empty("Sin archivos de texto", null),
      notice("info", "Guardar cambia solo esta copia. Después usa los botones de sincronización para llevarla al otro harness."));
  } else {
    body = h("div", { class: "stack" }, tabs(D, A),
      h("div", { class: "split" },
        h("nav", { class: "files", "aria-label": "Archivos" }, rows.map((r) => h("button", {
          type: "button", class: `file ${r.rel === current ? "on" : ""}`, onclick: () => A.setDrawer({ file: r.rel }),
        }, h("span", { class: `fdot ${r.state === "igual" ? "ok" : r.state === "distinto" ? "warn" : "info"}` }), h("span", { class: "mono" }, r.rel), h("span", { class: "muted small" }, r.state)))),
        current ? lazy(async () => ({
          before: item.oc?.files.has(current) ? await A.readText(ocPath(current)) : "",
          after: item.cx?.files.has(current) ? await A.readText(cxPath(current)) : "",
        }), ({ before, after }) => diffView(before, after, "OpenCode", "Codex")) : empty("Sin archivos", null)),
      h("div", { class: "linkline" }, mark("cl", item.link === "linked" ? "link-ok" : item.link ? "link-bad" : "missing", ""),
        h("span", null, "Claude Code: ", item.link ? LINK_LABEL[item.link] || item.link : "sin copia de OpenCode que enlazar"),
        item.link && item.link !== "linked" && item.link !== "unknown" ? btn("Enlazar", A.link, { small: true, iconName: "link" }) : null));
  }

  const footer = [];
  if (item.oc && item.cx && item.issue !== "equal") {
    footer.push(btn("Usar versión de Codex", () => A.syncSkill(item, "cx"), { iconName: "cx" }));
    footer.push(btn("Usar versión de OpenCode", () => A.syncSkill(item, "oc"), { variant: "primary", iconName: "oc" }));
  } else if (item.issue === "only-oc") footer.push(btn("Crear en Codex", () => A.syncSkill(item, "oc"), { variant: "primary", iconName: "cx" }));
  else if (item.issue === "only-cx") footer.push(btn("Crear en OpenCode", () => A.syncSkill(item, "cx"), { variant: "primary", iconName: "oc" }));
  const folder = item.oc?.path || item.cx?.path;
  return shell(item.name, "Skill", item, body, [btn("Abrir carpeta", () => A.showInFolder(folder), { iconName: "folder" }), h("span", { class: "grow" }), ...footer], A);
}

/* ---------- comandos ---------- */
function commandDetail(item, D, S, A) {
  let body;
  if (item.issue === "wrapper") {
    body = h("div", { class: "stack" },
      notice("info", `Es un envoltorio de la skill «${item.wrapper}». Claude Code ya la expone como /${item.wrapper}, así que no necesita un comando propio. Detectado por heurística: si no es así, créale el par.`),
      lazy(() => A.readText(item.oc.path), (t) => h("pre", { class: "code-view" }, t)));
  } else if (D.tab === "edit") {
    const hh = D.editH && item[D.editH] ? D.editH : item.oc ? "oc" : "cl";
    body = h("div", { class: "stack" }, tabs(D, A),
      segmented(["oc", "cl"].filter((x) => item[x]).map((x) => [x, harnessLabel(x)]), hh, (v) => A.setDrawer({ editH: v }), "Copia"),
      editor(D, A, item[hh].path, `${hh === "oc" ? "opencode" : "claude"}/commands/${item.name}.md`));
  } else {
    body = h("div", { class: "stack" }, tabs(D, A),
      item.oc && item.cl
        ? lazy(async () => ({ before: await A.readText(item.oc.path), after: await A.readText(item.cl.path) }), ({ before, after }) => diffView(before, after, "OpenCode", "Claude Code"))
        : lazy(() => A.readText((item.oc || item.cl).path), (t) => h("pre", { class: "code-view" }, t)),
      notice("info", "El estado compara solo el cuerpo: las claves propias de cada harness (agent, allowed-tools, argument-hint…) no cuentan como diferencia."));
  }
  if (D.disableMI === undefined) D.disableMI = /\b(commit|push|rm|del)\b/i.test(item.oc?.body || "");
  const dmi = h("label", { class: "inline-check" },
    h("input", { type: "checkbox", id: "dmi", checked: D.disableMI, onchange: (e) => { D.disableMI = e.target.checked; } }),
    "Solo invocación manual en Claude Code (disable-model-invocation)");
  const footer = [];
  if (item.issue === "wrapper") footer.push(btn("Crear par en Claude Code igualmente", () => A.syncCommand(item, "oc", { disableModelInvocation: D.disableMI }), { iconName: "cl" }));
  else if (item.oc && item.cl && item.issue !== "equal") {
    footer.push(btn("Usar versión de Claude Code", () => A.syncCommand(item, "cl"), { iconName: "cl" }));
    footer.push(btn("Usar versión de OpenCode", () => A.syncCommand(item, "oc", { disableModelInvocation: D.disableMI }), { variant: "primary", iconName: "oc" }));
  } else if (item.issue === "only-oc") footer.push(btn("Crear en Claude Code", () => A.syncCommand(item, "oc", { disableModelInvocation: D.disableMI }), { variant: "primary", iconName: "cl" }));
  else if (item.issue === "only-cl") footer.push(btn("Crear en OpenCode", () => A.syncCommand(item, "cl"), { variant: "primary", iconName: "oc" }));
  return shell(item.name, "Comando", item, body, [item.oc && item.issue !== "only-cl" ? dmi : null, h("span", { class: "grow" }), ...footer], A);
}

/* ---------- agentes ---------- */
function agentDetail(item, D, S, A) {
  const present = ["oc", "cx", "cl"].filter((x) => item[x]);
  const canonical = (x) => { const a = readAgent(item, x); return `description: ${a.description}\n\n${a.instructions}`; };
  let body;
  if (D.tab === "edit") {
    const hh = D.editH && item[D.editH] ? D.editH : present[0];
    body = h("div", { class: "stack" }, tabs(D, A),
      segmented(present.map((x) => [x, harnessLabel(x)]), hh, (v) => A.setDrawer({ editH: v }), "Copia"),
      editor(D, A, item[hh].path, item[hh].path.split("/").slice(-3).join("/")));
  } else {
    const pairs = [];
    for (let i = 0; i < present.length; i++) for (let j = i + 1; j < present.length; j++) pairs.push(`${present[i]}-${present[j]}`);
    const pair = D.pair && pairs.includes(D.pair) ? D.pair : pairs[0];
    body = h("div", { class: "stack" }, tabs(D, A),
      pair
        ? [segmented(pairs.map((p) => [p, h("span", { class: "pair" }, harnessLabel(p.split("-")[0]), "↔", harnessLabel(p.split("-")[1]))]), pair, (v) => A.setDrawer({ pair: v }), "Comparar"),
            diffView(canonical(pair.split("-")[0]), canonical(pair.split("-")[1]), HARNESS_NAME[pair.split("-")[0]], HARNESS_NAME[pair.split("-")[1]]),
            notice("info", "Se comparan descripción e instrucciones normalizadas: el formato (.md o .toml) no cuenta como diferencia.")]
        : [notice("warn", `Solo existe en ${HARNESS_NAME[present[0]]}.`), lazy(() => A.readText(item[present[0]].path), (t) => h("pre", { class: "code-view" }, t))]);
  }
  const from = D.from && item[D.from] ? D.from : present[0];
  const targets = ["oc", "cx", "cl"].filter((x) => x !== from);
  D.targets = D.targets?.filter((t) => targets.includes(t)) ?? targets.filter((t) => !item[t] || item.issue !== "equal");
  const footer = h("div", { class: "row gap wrap" },
    h("span", { class: "muted small" }, "Usar versión de"),
    segmented(present.map((x) => [x, harnessLabel(x)]), from, (v) => A.setDrawer({ from: v, targets: null }), "Fuente"),
    h("span", { class: "muted small" }, "en"),
    targets.map((t) => h("label", { class: "inline-check" }, h("input", { type: "checkbox", checked: D.targets.includes(t), onchange: (e) => { D.targets = e.target.checked ? [...D.targets, t] : D.targets.filter((x) => x !== t); } }), harnessLabel(t))),
    h("span", { class: "grow" }),
    btn("Revisar conversión", () => A.syncAgent(item, from, D.targets), { variant: "primary", iconName: "sync" }));
  return shell(item.name, "Agente", item, body, footer, A);
}

/* ---------- configuración ---------- */
function configDetail(item, D, S, A) {
  const path = join(S.repo, item.name);
  return shell(item.name, "Configuración", item, h("div", { class: "stack" },
    h("div", { class: "table" }, item.rows.map((r) => h("div", { class: "trow" }, h("span", { class: "mono" }, r.target.replace(S.home, "~")), chip(linkSeverity(r.state), LINK_LABEL[r.state] || r.state)))),
    item.modified ? notice("info", "Tiene cambios sin commit. Como el destino es un enlace, lo que cambie el harness cambia el repo.", btn("Ver en Git", () => { A.closeDetail(); A.go("git"); }, { small: true })) : null,
    /\.(json|jsonc|toml|md|js)$/.test(item.name) ? lazy(() => A.readText(path), (t) => h("pre", { class: "code-view" }, t ?? "(directorio)")) : null),
  [btn("Abrir", () => A.openPath(path), { iconName: "external" }), h("span", { class: "grow" }), item.severity !== "ok" ? btn("Enlazar", A.link, { variant: "primary", iconName: "link" }) : null], A);
}

/* ---------- crear ---------- */
const CREATE_TARGETS = { skill: ["oc", "cx"], command: ["oc", "cl"], agent: ["oc", "cx", "cl"] };

function createForm(D, S, A) {
  const f = D.form;
  const taken = (name) => {
    const m = S.model;
    const list = f.type === "skill" ? m.skills : f.type === "command" ? m.commands : m.agents;
    return list.some((x) => x.name === name);
  };
  const nameErr = !f.name ? "" : !KEBAB.test(f.name) ? "Usa minúsculas, números y guiones (kebab-case)." : taken(f.name) ? "Ya existe con ese nombre." : "";
  const status = h("p", { class: `field-msg ${nameErr ? "bad" : ""}`, id: "name-msg" }, nameErr || "Será el nombre de la carpeta o del archivo.");
  const submit = btn("Revisar y crear", () => A.create(f), { variant: "primary", iconName: "check", disabled: !!nameErr || !f.name || !f.description.trim() || !f.targets.length });
  const sync = () => {
    const err = !f.name ? "" : !KEBAB.test(f.name) ? "Usa minúsculas, números y guiones (kebab-case)." : taken(f.name) ? "Ya existe con ese nombre." : "";
    status.textContent = err || "Será el nombre de la carpeta o del archivo.";
    status.className = `field-msg ${err ? "bad" : ""}`;
    submit.disabled = !!err || !f.name || !f.description.trim() || !f.targets.length;
  };
  const body = h("div", { class: "stack form" },
    segmented([["skill", "Skill"], ["command", "Comando"], ["agent", "Agente"]], f.type, (v) => { f.type = v; f.targets = [...CREATE_TARGETS[v]]; A.renderDrawer(); }, "Tipo"),
    h("label", { for: "f-name" }, "Nombre"),
    h("input", { id: "f-name", type: "text", value: f.name, "aria-describedby": "name-msg", autocomplete: "off", oninput: (e) => { f.name = e.target.value.trim(); sync(); } }),
    status,
    h("label", { for: "f-desc" }, "Descripción"),
    h("input", { id: "f-desc", type: "text", value: f.description, placeholder: "Cuándo debe usarse, en una frase", oninput: (e) => { f.description = e.target.value; sync(); } }),
    h("label", { for: "f-body" }, f.type === "agent" ? "Instrucciones" : "Contenido"),
    h("textarea", { id: "f-body", class: "editor short", value: f.body, oninput: (e) => { f.body = e.target.value; } }),
    h("fieldset", null, h("legend", null, "Crear en"),
      CREATE_TARGETS[f.type].map((t) => h("label", { class: "inline-check" },
        h("input", { type: "checkbox", checked: f.targets.includes(t), onchange: (e) => { f.targets = e.target.checked ? [...f.targets, t] : f.targets.filter((x) => x !== t); sync(); } }), harnessLabel(t))),
      f.type === "skill" ? h("p", { class: "muted small" }, "Claude Code recibe la copia de OpenCode al enlazarla.") : f.type === "command" ? h("p", { class: "muted small" }, "Codex no admite comandos personalizados.") : null));
  return shell("Crear", "Nuevo", null, body, [h("span", { class: "grow" }), btn("Cancelar", A.closeDetail), submit], A);
}

export function drawerView(D, S, A) {
  if (D.kind === "create") return createForm(D, S, A);
  const key = { skill: "skills", command: "commands", agent: "agents", config: "config" }[D.kind];
  const item = S.model?.[key].find((x) => x.name === D.name);
  if (!item) return shell(D.name, "No encontrado", null, empty("Ya no existe", "Puede que se haya renombrado o eliminado al actualizar."), null, A);
  if (D.kind === "skill") return skillDetail(item, D, S, A);
  if (D.kind === "command") return commandDetail(item, D, S, A);
  if (D.kind === "agent") return agentDetail(item, D, S, A);
  return configDetail(item, D, S, A);
}
