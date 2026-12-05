// Páginas principales. Reciben el estado (S) y las acciones (A); no escriben en disco por sí mismas.
// Todas ocupan el alto de la ventana: las listas se paginan con pager() en lugar de hacer scroll.
import { h, icon, timeAgo } from "./dom.js";
import { chip, mark, btn, segmented, empty, skeleton, notice, diffView, harnessLabel, harnessHead, harnessOfPath, pager, HARNESS_NAME } from "./components.js";
import { LINK_LABEL, linkSeverity, getSkip } from "../links.js";
import { HARNESS_REWRITTEN, branchPolicy, conflictFiles, WORK_BRANCH } from "../git.js";
import { isDiverged, divergedFailure, branchFailure, gitStateFailure, installFailure } from "../rescue.js";
import { needsAttention, plural } from "../util.js";
import { missingCreatable } from "../rules.js";

const KIND_LABEL = { skill: "Skill", command: "Comando", agent: "Agente", config: "Config" };
const KIND_ICON = { skill: "skill", command: "command", agent: "agent", config: "config" };

/** Alturas de fila (px) de cada lista paginada; el CSS las fija con --rowh. */
export const ROW_H = { attention: 46, list: 58, doctor: 50, externals: 50, change: 38, commit: 36, activity: 58, step: 34 };

const pageOf = (S, A) => ({ S, onPage: A.setPage });

/** Icono del harness de una ruta, o un hueco del mismo ancho para alinear filas. */
const pathHarness = (p) => {
  const x = harnessOfPath(p);
  return x ? h("span", { class: `row-harness h-${x}`, title: HARNESS_NAME[x] }, icon(x, 16)) : h("span", { class: "row-harness", "aria-hidden": "true" }, icon("folder", 16));
};

/* ---------- acción rápida de una fila con problema ---------- */
export function quickAction(item, A) {
  const open = (label = "Ver diferencias") => btn(label, () => A.openDetail(item), { small: true });
  if (item.kind === "skill") {
    if (item.issue === "only-oc") return btn("Crear en Codex", () => A.syncSkill(item, "oc"), { small: true, iconName: "cx" });
    if (item.issue === "only-cx") return btn("Crear en OpenCode", () => A.syncSkill(item, "cx"), { small: true, iconName: "oc" });
    if (item.issue === "equal" && item.link && item.link !== "linked") return btn("Enlazar", A.link, { small: true, iconName: "link" });
    return open();
  }
  if (item.kind === "command") {
    if (item.issue === "only-oc") return btn("Crear en Claude Code", () => A.syncCommand(item, "oc"), { small: true, iconName: "cl" });
    if (item.issue === "only-cl") return btn("Crear en OpenCode", () => A.syncCommand(item, "cl"), { small: true, iconName: "oc" });
    return open();
  }
  if (item.kind === "config") return btn("Enlazar", A.link, { small: true, iconName: "link" });
  return open("Ver detalle");
}

/* ---------- Inicio ---------- */
function stage({ iconName, title, place, sev, headline, sub, action, secondary }) {
  return h("article", { class: `stage s-${sev}` },
    h("header", null, h("span", { class: "stage-icon" }, icon(iconName, 18)), h("div", null, h("h3", null, title), h("span", { class: "muted small place" }, place))),
    h("div", { class: "stage-state" }, h("span", { class: `dot ${sev}` }), h("strong", null, headline)),
    sub ? h("p", { class: "muted small clamp" }, sub) : null,
    h("div", { class: "stage-actions" }, action, secondary));
}

const connector = (top, bottom) => h("div", { class: "connector", "aria-hidden": "true" }, h("span", null, top), icon("sync", 18), h("span", null, bottom));

export function homeView(S, A) {
  const m = S.model;
  const g = S.git;
  let gh;
  if (!g) gh = { sev: "bad", headline: "Git no disponible", sub: S.gitError, action: btn("Pedir ayuda a Claude", () => A.rescue(gitStateFailure(S.gitError)), { small: true, iconName: "sync" }) };
  else if (conflictFiles(g.files).length) gh = { sev: "bad", headline: "Hay archivos en conflicto", sub: `${plural(conflictFiles(g.files).length, "archivo", "archivos")} con cambios propios y de GitHub a la vez.`, action: btn("Resolver conflictos", A.resolveConflicts, { variant: "primary", iconName: "sync" }) };
  else if (isDiverged(g)) gh = { sev: "bad", headline: "El clon y GitHub divergieron", sub: `${plural(g.ahead, "commit propio", "commits propios")} y ${plural(g.behind, "commit distinto", "commits distintos")} en GitHub.`, action: btn("Pedir ayuda a Claude", () => A.rescue(divergedFailure(g)), { variant: "primary", iconName: "sync" }) };
  else if (g.behind) gh = { sev: "warn", headline: `${plural(g.behind, "commit", "commits")} por traer`, sub: g.incoming[0]?.subject, action: btn(`Traer cambios`, A.pull, { variant: "primary", iconName: "down" }) };
  else if (g.ahead) gh = { sev: "info", headline: `${plural(g.ahead, "commit", "commits")} sin publicar`, sub: g.outgoing[0]?.subject, action: btn("Publicar", A.push, { variant: "primary", iconName: "up" }) };
  else if (g.files.length) gh = { sev: "info", headline: `${plural(g.files.length, "cambio", "cambios")} sin guardar`, sub: "Revísalos y crea un commit para llevarlos a otros equipos.", action: btn("Revisar y guardar", () => A.go("git"), { variant: "primary", iconName: "git" }) };
  else gh = { sev: "ok", headline: "Al día con GitHub", sub: S.fetchError ? `No se pudo comprobar: ${S.fetchError}` : `Comprobado ${timeAgo(S.fetchedAt)}`, action: btn("Comprobar ahora", A.fetch, { busy: S.fetching, iconName: "refresh" }) };

  const pending = m.counts.skills.pending + m.counts.commands.pending + m.counts.agents.pending;
  const creatable = missingCreatable(m);
  const firstPending = ["skills", "commands", "agents"].find((k) => m.counts[k].pending);
  const clon = pending
    ? { sev: "warn", headline: `${plural(pending, "diferencia", "diferencias")} entre harness`, sub: `${m.counts.skills.pending} skills, ${m.counts.commands.pending} comandos, ${m.counts.agents.pending} agentes`,
        action: btn("Revisar", () => A.go(firstPending === "skills" ? "skills" : firstPending === "commands" ? "comandos" : "agentes"), { variant: "primary", iconName: "right" }),
        secondary: creatable.length ? btn(`Crear ${creatable.length} que faltan`, A.createMissing, { iconName: "plus" }) : null }
    : { sev: "ok", headline: "Harness alineados", sub: `${m.skills.length} skills · ${m.commands.length} comandos · ${m.agents.length} agentes`, action: btn("Nueva skill", () => A.openCreate("skill"), { iconName: "plus" }) };

  const unlinked = m.unlinked.length;
  const eq = S.doctorError
    ? { sev: "bad", headline: "No se pudo auditar", sub: S.doctorError, action: btn("Pedir ayuda a Claude", () => A.rescue(installFailure(S.doctorError)), { small: true, iconName: "sync" }) }
    : unlinked
      ? { sev: "warn", headline: `${plural(unlinked, "enlace pendiente", "enlaces pendientes")}`, sub: "Algunos elementos del clon todavía no llegan a los harness de este equipo.", action: btn("Enlazar", A.link, { variant: "primary", iconName: "link" }) }
      : m.adoptable.length
        ? { sev: "info", headline: `${plural(m.adoptable.length, "skill fuera del repo", "skills fuera del repo")}`, sub: m.adoptable.map((e) => e.name).join(", "), action: btn("Revisar", () => A.go("enlaces"), { variant: "primary", iconName: "adopt" }) }
        : { sev: "ok", headline: "Todo enlazado", sub: `${S.doctor.rows.length} enlaces verificados`, action: btn("Ver enlaces", () => A.go("enlaces"), { iconName: "link" }) };

  const attention = m.attention;
  const harnesses = h("span", { class: "harness-row" }, ["oc", "cx", "cl"].map((x) => harnessLabel(x)));
  return h("div", { class: "page fit" },
    h("section", { class: "pipeline", "aria-label": "Estado de sincronización" },
      stage({ iconName: "cloud", title: "GitHub", place: g?.upstream || "origin", ...gh }),
      connector("pull", "push"),
      stage({ iconName: "folder", title: "Clon", place: harnesses, ...clon }),
      connector("install.ps1", "enlaces"),
      stage({ iconName: "laptop", title: "Este equipo", place: S.platform === "win32" ? "Windows" : S.platform, ...eq })),
    h("section", { class: "panel grow-panel" },
      h("div", { class: "panel-head" }, h("h2", null, "Requiere atención"), attention.length ? chip("warn", String(attention.length)) : chip("ok", "nada pendiente"),
        h("span", { class: "grow" }),
        btn("Nueva skill", () => A.openCreate("skill"), { small: true, iconName: "skill" }),
        btn("Nuevo comando", () => A.openCreate("command"), { small: true, iconName: "command" }),
        btn("Nuevo agente", () => A.openCreate("agent"), { small: true, iconName: "agent" })),
      pager({
        key: "attention", items: attention, rowH: ROW_H.attention, ...pageOf(S, A), cls: "attention",
        emptyNode: empty("Todo está sincronizado", "Los tres harness coinciden y este equipo tiene sus enlaces al día."),
        renderRow: (it) => h("div", { class: `arow sev-${it.severity}`, role: "listitem" },
          h("span", { class: "kind" }, icon(KIND_ICON[it.kind], 15), KIND_LABEL[it.kind]),
          h("button", { class: "row-link", type: "button", onclick: () => A.openDetail(it) }, it.name),
          h("div", { class: "marks" }, marksFor(it)),
          chip(it.severity, it.label),
          h("span", { class: "grow" }),
          quickAction(it, A)),
      })));
}

/* ---------- Listas por tipo ---------- */
const LIST_META = {
  skill: { title: "Skills", hint: "OpenCode y Codex guardan una copia cada uno; Claude Code usa la de OpenCode mediante un enlace.", create: "Nueva skill" },
  command: { title: "Comandos", hint: "OpenCode y Claude Code tienen comandos propios; Codex no los admite. Los envoltorios de skill no necesitan par.", create: "Nuevo comando" },
  agent: { title: "Agentes", hint: "Se comparan por nombre: .md en OpenCode y Claude Code, .toml en Codex.", create: "Nuevo agente" },
  config: { title: "Configuración", hint: "Archivos del clon enlazados a cada harness por install.ps1.", create: null },
};

function marksFor(it) {
  if (it.kind === "skill") {
    const st = (v) => (!v ? "missing" : it.issue === "different" || it.issue === "intentional" ? "diff" : "ok");
    const cl = !it.link ? ["missing", "sin copia de OpenCode que enlazar"] : it.link === "unknown" ? ["unknown", "sin auditoría"] : [it.link === "linked" ? "link-ok" : "link-bad", LINK_LABEL[it.link] || it.link];
    return [mark("oc", st(it.oc), it.oc ? "presente" : "falta"), mark("cx", st(it.cx), it.cx ? "presente" : "falta"), mark("cl", cl[0], cl[1])];
  }
  if (it.kind === "command") {
    const st = (v) => (!v ? (it.issue === "wrapper" ? "na" : "missing") : it.issue === "different" ? "diff" : "ok");
    return [mark("oc", st(it.oc), it.oc ? "presente" : "falta"), mark("cx", "na", "no admite comandos"), mark("cl", st(it.cl), it.cl ? "presente" : it.issue === "wrapper" ? `usa /${it.wrapper}` : "falta")];
  }
  if (it.kind === "agent") {
    const st = (v) => (!v ? "missing" : it.issue === "different" ? "diff" : "ok");
    return ["oc", "cx", "cl"].map((x) => mark(x, st(it[x]), it[x] ? "presente" : "falta"));
  }
  // Configuración: un marcador por harness al que llega el archivo.
  const by = { oc: [], cx: [], cl: [] };
  for (const r of it.rows || []) { const x = harnessOfPath(r.target); if (x) by[x].push(r); }
  return ["oc", "cx", "cl"].map((x) => {
    if (!by[x].length) return mark(x, "na", "no aplica");
    const ok = by[x].every((r) => r.state === "linked");
    return mark(x, ok ? "link-ok" : "link-bad", by[x].map((r) => `${r.target}: ${LINK_LABEL[r.state] || r.state}`).join("\n"));
  });
}

export function listView(kind, S, A) {
  const meta = LIST_META[kind];
  const key = { skill: "skills", command: "commands", agent: "agents", config: "config" }[kind];
  const all = S.model[key];
  const filter = S.filter[kind] || "all";
  const q = S.query.trim().toLowerCase();
  const items = all.filter((it) =>
    (filter === "all" || (filter === "pending" ? needsAttention(it.severity) : it.issue === "different" || it.issue === "intentional"))
    && (!q || it.name.toLowerCase().includes(q) || (it.description || "").toLowerCase().includes(q)));
  const pend = all.filter((x) => needsAttention(x.severity)).length;
  const diffN = all.filter((x) => x.issue === "different" || x.issue === "intentional").length;
  const creatable = missingCreatable(S.model).filter((x) => x.kind === kind);

  const row = (it) => h("div", { class: `item sev-${it.severity}`, role: "listitem" },
    h("button", { class: "item-main", type: "button", onclick: () => A.openDetail(it) },
      h("span", { class: "item-name" }, h("span", { class: "ellip" }, it.name), it.modified ? chip("info", "sin commit") : null),
      h("span", { class: "item-desc" }, it.description || "Sin descripción")),
    h("div", { class: "marks" }, marksFor(it)),
    chip(it.severity, it.label),
    h("div", { class: "item-actions" }, needsAttention(it.severity) ? quickAction(it, A) : btn("Detalle", () => A.openDetail(it), { small: true })));

  const noData = all.length
    ? empty("Sin resultados", "Ningún elemento coincide con el filtro o la búsqueda.")
    : empty(`No hay ${meta.title.toLowerCase()}`, kind === "agent" ? "Ningún harness define agentes todavía. Crea el primero y se generará en los tres formatos." : null,
        meta.create ? btn(meta.create, () => A.openCreate(kind), { variant: "primary", iconName: "plus" }) : null);

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, meta.title), h("p", { class: "muted" }, meta.hint)),
      h("div", { class: "head-actions" },
        creatable.length ? btn(`Crear ${creatable.length} que faltan`, A.createMissing, { iconName: "plus" }) : null,
        meta.create ? btn(meta.create, () => A.openCreate(kind), { variant: "primary", iconName: "plus" }) : null)),
    h("div", { class: "toolbar" },
      segmented([["all", `Todos ${all.length}`], ["pending", `Pendientes ${pend}`], ["diff", `Distintos ${diffN}`]], filter, (v) => A.setFilter(kind, v), "Filtro"),
      h("label", { class: "search" }, icon("search", 15),
        h("input", { id: "search", type: "search", placeholder: "Buscar por nombre o descripción  (Ctrl+K)", value: S.query, oninput: (e) => A.setQuery(e.target.value) }))),
    S.loading && !S.model ? skeleton() : h("section", { class: "panel grow-panel" },
      h("div", { class: "item thead", "aria-hidden": "true" },
        h("span", null, "Nombre"),
        h("div", { class: "marks" }, ["oc", "cx", "cl"].map(harnessHead)),
        h("span", null, "Estado"),
        h("span", null)),
      pager({ key: `list-${kind}`, items, rowH: ROW_H.list, ...pageOf(S, A), renderRow: row, emptyNode: noData })));
}

/* ---------- Enlaces ---------- */
const LINK_GROUP = (r) => !r.source ? "Aviso" : r.source === "AGENTS.md" ? "Instrucciones" : r.source.startsWith("opencode/skills/") ? "Skill" : "Config";

export function linksView(S, A) {
  const rows = S.doctor?.rows || [];
  const bad = rows.filter((r) => r.state !== "linked");
  // Primero lo que requiere acción; después por harness de destino.
  const order = { cl: 0, cx: 1, oc: 2 };
  const sorted = [...rows].sort((a, b) => (a.state === "linked") - (b.state === "linked")
    || (order[harnessOfPath(a.target)] ?? 3) - (order[harnessOfPath(b.target)] ?? 3) || a.target.localeCompare(b.target));
  const tilde = (p) => (p || "").replace(S.home, "~");

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, "Enlaces de este equipo"), h("p", { class: "muted" }, "install.ps1 enlaza el clon con ~/.claude, ~/.codex y ~/.config/opencode. Instalar siempre muestra antes una simulación.")),
      h("div", { class: "head-actions" },
        btn("Quitar enlaces", A.unlink, { iconName: "close" }),
        btn(bad.length ? `Enlazar ${bad.length} pendientes` : "Volver a enlazar", A.link, { variant: "primary", iconName: "link" }))),
    S.doctorError ? notice("bad", S.doctorError, btn("Pedir ayuda a Claude", () => A.rescue(installFailure(S.doctorError)), { small: true, iconName: "sync" })) : null,
    getSkip().length ? notice("info", `La app omite ${getSkip().join(", ")} porque Windows le impide modificar su destino en AppData. Enlázalo desde tu terminal: pwsh -NoProfile -File "${S.repo}/install.ps1"`, btn("Gestionarlo desde la app otra vez", A.unskip, { small: true })) : null,
    h("div", { class: "cols" },
      h("section", { class: "panel grow-panel" },
        h("div", { class: "panel-head" }, h("h2", null, "Auditoría (-Doctor)"), chip(bad.length ? "warn" : "ok", `${rows.length - bad.length} de ${rows.length} enlazados`)),
        pager({
          key: "doctor", items: sorted, rowH: ROW_H.doctor, ...pageOf(S, A),
          emptyNode: empty("Sin datos", "No se pudo ejecutar la auditoría."),
          renderRow: (r) => h("div", { class: "trow2", role: "listitem" },
            pathHarness(r.target),
            h("div", { class: "two-line" },
              h("span", { class: "mono ellip", title: r.target }, tilde(r.target)),
              h("span", { class: "muted small ellip", title: r.source || r.note }, `${LINK_GROUP(r)} · ${r.source || r.note || ""}`)),
            chip(linkSeverity(r.state), LINK_LABEL[r.state] || r.state)),
        })),
      h("section", { class: "panel grow-panel" },
        h("div", { class: "panel-head" }, h("h2", null, "Fuera del repo"), chip(S.model.adoptable.length ? "info" : "ok", plural(S.externals.length, "elemento", "elementos"))),
        h("p", { class: "muted small pad top" }, "Carpetas en los directorios de skills de los harness que el clon no gestiona. Adóptalas para llevarlas a tus otros equipos."),
        pager({
          key: "externals", items: S.externals, rowH: ROW_H.externals, ...pageOf(S, A),
          emptyNode: empty("Nada fuera del repo", null),
          renderRow: (e) => h("div", { class: "trow2", role: "listitem" },
            pathHarness(e.display),
            h("div", { class: "two-line" },
              h("span", { class: "mono ellip", title: e.display }, e.display),
              h("span", { class: "muted small ellip" }, e.isLink ? `enlace a ${tilde(e.realPath)}` : e.hasSkill ? "carpeta propia" : "no es una skill (sin SKILL.md)")),
            e.hasSkill ? btn("Adoptar", () => A.adopt(e), { small: true, iconName: "adopt", title: "Adoptar al repo" }) : chip("mute", "ignorado")),
        }))));
}

/* ---------- Git ---------- */
const commitRow = (c) => h("div", { class: "crow", role: "listitem" }, h("span", { class: "mono muted" }, c.hash), h("span", { class: "ellip", title: c.subject }, c.subject));

export function gitView(S, A) {
  const g = S.git;
  if (!g) return h("div", { class: "page fit" }, h("h1", null, "Git"), notice("bad", S.gitError || "No se pudo leer el estado de git.", btn("Pedir ayuda a Claude", () => A.rescue(gitStateFailure(S.gitError)), { small: true, iconName: "sync" })));
  const policy = branchPolicy(g);
  const sel = S.gitSel;
  const allOn = g.files.length && g.files.every((f) => sel.has(f.path));
  const rewritten = g.files.filter((f) => HARNESS_REWRITTEN.includes(f.path));

  const tabsAvail = [["in", `Por traer ${g.incoming.length}`, g.incoming], ["out", `Por publicar ${g.outgoing.length}`, g.outgoing], ["recent", "Historial", g.recent]];
  const auto = g.incoming.length ? "in" : g.outgoing.length ? "out" : "recent";
  const tab = S.gitTab && tabsAvail.some(([id]) => id === S.gitTab) ? S.gitTab : auto;
  const commits = tabsAvail.find(([id]) => id === tab)[2];

  const left = h("section", { class: "panel grow-panel" },
    h("div", { class: "panel-head" }, h("h2", null, "Cambios sin guardar"), chip(g.files.length ? "info" : "ok", String(g.files.length)),
      g.files.length ? h("label", { class: "check-all" }, h("input", { type: "checkbox", id: "git-all", checked: allOn, onchange: (e) => A.gitSelectAll(e.target.checked) }), "Seleccionar todo") : null),
    rewritten.length ? notice("info", `${rewritten.map((f) => f.path).join(", ")} ${rewritten.length > 1 ? "son archivos" : "es un archivo"} que el propio harness reescribe al cambiar ajustes. Revisa el diff antes de incluirlo.`) : null,
    pager({
      key: "git-files", items: g.files, rowH: ROW_H.change, ...pageOf(S, A),
      emptyNode: empty("Árbol de trabajo limpio", "No hay cambios locales."),
      renderRow: (f) => h("div", { class: `change ${S.gitPreview?.path === f.path ? "on" : ""}`, role: "listitem" },
        h("input", { type: "checkbox", id: `chk-${f.path}`, "aria-label": `Incluir ${f.path}`, checked: sel.has(f.path), onchange: (e) => A.gitToggle(f.path, e.target.checked) }),
        h("span", { class: `st st-${f.label}` }, f.label),
        pathHarness(`/${f.path.replace(/^claude\//, ".claude/").replace(/^codex\//, ".codex/")}`),
        h("button", { class: "row-link mono", type: "button", title: "Ver diff", onclick: () => A.gitShow(f) }, f.path),
        h("button", { class: "link-btn", type: "button", title: `Descartar los cambios de ${f.path}`, onclick: () => A.discard([f.path]) }, "Descartar")),
    }),
    g.files.length ? h("div", { class: "composer" },
      h("label", { for: "commit-msg" }, "Mensaje del commit"),
      h("textarea", { id: "commit-msg", rows: "2", value: S.gitMsg, oninput: (e) => A.gitMessage(e.target.value) }),
      h("div", { class: "composer-actions" },
        h("span", { class: "muted small" }, `${sel.size} de ${g.files.length} archivos seleccionados`),
        btn("Descartar", () => A.discard([...sel]), { disabled: !sel.size, title: "Descarta los cambios de los archivos seleccionados" }),
        btn(`Crear commit`, A.commit, { variant: "primary", iconName: "check", disabled: !policy.ok || !sel.size || !S.gitMsg.trim(), title: policy.ok ? null : policy.message }))) : null);

  const right = S.gitPreview
    ? h("section", { class: "panel grow-panel diff-panel" },
        h("div", { class: "panel-head" }, h("h2", { class: "mono ellip" }, S.gitPreview.path), h("span", { class: "grow" }),
          btn("Cerrar diff", () => A.gitShow({ path: S.gitPreview.path }), { small: true, iconName: "close" })),
        h("div", { class: "fill" }, S.gitPreview.loading ? h("p", { class: "muted pad top" }, "Cargando diff…") : diffView(S.gitPreview.before, S.gitPreview.after, "Último commit", "Ahora")))
    : h("section", { class: "panel grow-panel" },
        h("div", { class: "panel-head" }, segmented(tabsAvail.map(([id, label]) => [id, label]), tab, A.setGitTab, "Commits")),
        pager({ key: `git-${tab}`, items: commits, rowH: ROW_H.commit, ...pageOf(S, A), renderRow: commitRow,
          emptyNode: empty(tab === "in" ? "Nada por traer" : tab === "out" ? "Nada por publicar" : "Sin historial", null) }));

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, "Git"), h("p", { class: "muted" }, h("span", { class: "mono" }, g.branch), g.upstream ? [" → ", h("span", { class: "mono" }, g.upstream)] : " (sin rama remota)", ` · comprobado ${timeAgo(S.fetchedAt)}`)),
      h("div", { class: "head-actions" },
        btn("Comprobar GitHub", A.fetch, { iconName: "refresh", busy: S.fetching }),
        btn(g.behind ? `Traer ${g.behind}` : "Traer", A.pull, { iconName: "down", disabled: !g.behind }),
        btn(g.ahead ? `Publicar ${g.ahead}` : "Publicar", A.push, { variant: "primary", iconName: "up", disabled: !policy.ok || (!g.ahead && g.upstream !== ""), title: policy.ok ? `Publica en origin/${WORK_BRANCH}` : policy.message }))),
    policy.ok ? null : notice("bad", policy.message, btn("Pedir ayuda a Claude", () => A.rescue(branchFailure(g)), { small: true, iconName: "sync" })),
    conflictFiles(g.files).length ? notice("bad", `Hay ${plural(conflictFiles(g.files).length, "archivo en conflicto", "archivos en conflicto")}: tu commit y GitHub cambiaron las mismas líneas. Elige qué versión conservar.`, btn("Resolver conflictos", A.resolveConflicts, { small: true, variant: "primary", iconName: "sync" })) : null,
    isDiverged(g) ? notice("bad", `El clon y GitHub divergieron: tienes ${plural(g.ahead, "commit propio", "commits propios")} y GitHub ${plural(g.behind, "commit distinto", "commits distintos")}. «Traer» no puede avanzar en línea recta.`, btn("Pedir ayuda a Claude", () => A.rescue(divergedFailure(g)), { small: true, iconName: "sync" })) : null,
    S.fetchError ? notice("warn", `No se pudo contactar con GitHub: ${S.fetchError}`) : null,
    h("div", { class: "cols" }, left, right));
}

/* ---------- Actividad ---------- */
const ACT_CHIP = (a) => chip(a.status === "ok" ? "ok" : a.status === "error" ? "bad" : "info", a.status === "ok" ? "aplicado" : a.status === "error" ? "falló" : "en curso");

export function activityView(S, A) {
  if (!S.activity.length) {
    return h("div", { class: "page fit" },
      h("div", { class: "page-head" }, h("div", null, h("h1", null, "Actividad"), h("p", { class: "muted" }, "Lo que la app ha cambiado en esta sesión, paso a paso."))),
      h("section", { class: "panel grow-panel" }, empty("Sin actividad todavía", "Cada sincronización, commit o enlace que apliques aparecerá aquí con sus pasos.")));
  }
  const selIdx = Math.min(S.actSel || 0, S.activity.length - 1);
  const selected = S.activity[selIdx];
  return h("div", { class: "page fit" },
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Actividad"), h("p", { class: "muted" }, "Lo que la app ha cambiado en esta sesión, paso a paso."))),
    h("div", { class: "cols" },
      h("section", { class: "panel grow-panel" },
        h("div", { class: "panel-head" }, h("h2", null, "Operaciones"), chip("mute", String(S.activity.length))),
        pager({
          key: "activity", items: S.activity, rowH: ROW_H.activity, ...pageOf(S, A),
          renderRow: (a) => {
            const i = S.activity.indexOf(a);
            const err = a.steps.find((s) => s.status === "error");
            return h("button", { class: `act-row ${i === selIdx ? "on" : ""}`, type: "button", role: "listitem", "aria-pressed": String(i === selIdx), onclick: () => A.selectActivity(i) },
              h("span", { class: "two-line" },
                h("span", { class: "row gap" }, ACT_CHIP(a), h("strong", { class: "ellip" }, a.title)),
                h("span", { class: "muted small ellip" }, `${new Date(a.time).toLocaleTimeString()} · ${plural(a.steps.length, "paso", "pasos")}${err ? ` · ${err.detail || "error"}` : ""}`)));
          },
        })),
      h("section", { class: "panel grow-panel" },
        h("div", { class: "panel-head" }, ACT_CHIP(selected), h("h2", { class: "ellip" }, selected.title)),
        pager({
          key: `steps-${selected.time}`, items: selected.steps, rowH: ROW_H.step, ...pageOf(S, A),
          emptyNode: empty("Sin pasos", null),
          renderRow: (s) => h("div", { class: `step-row ${s.status}`, role: "listitem", title: s.detail || s.label },
            h("span", { class: "step-dot", "aria-hidden": "true" }), h("span", { class: "mono ellip" }, s.label), s.detail ? h("span", { class: "muted small ellip" }, s.detail) : null),
        }))));
}
