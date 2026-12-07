// Menú «Mods» (solo Claude Code): carpetas de claude/mods/ y si settings.json las carga con CLAUDE_CODE_PLUGIN_DIRS.
// Recibe el estado (S) y las acciones (A); no escribe en disco: todo cambio pasa por un plan confirmado.
import { h } from "./dom.js";
import { chip, btn, notice, harnessLabel } from "./components.js";
import { readModDirs, modRows, modsPending } from "../mods.js";
import { LINK_LABEL, linkSeverity } from "../links.js";

function build(S) {
  if (!S.cfgFiles) return { rows: [], orphans: [], error: null };
  try { return { ...modRows(S.cfgFiles.mods, readModDirs(S.cfgFiles.texts.cl), S.doctor?.rows || []), error: null }; }
  catch (e) { return { rows: [], orphans: [], error: String(e.message || e) }; }
}

/** Mods sin cargar o sin enlace (insignia del menú lateral). */
export const modsAttention = (S) => modsPending(build(S).rows);

export function modsView(S, A) {
  const { rows, orphans, error } = build(S);

  const linkChip = (r) => (r.linkState ? chip(linkSeverity(r.linkState), LINK_LABEL[r.linkState] || r.linkState) : chip("info", "sin auditar"));

  const row = (r) => h("div", { class: "cfg-row" },
    h("div", { class: "mcp-sum" },
      h("div", { class: "mcp-name" }, h("strong", null, r.name), r.version ? h("span", { class: "muted small mono" }, `v${r.version}`) : null,
        chip(r.loaded ? "ok" : "warn", r.loaded ? "cargado" : "sin cargar"), linkChip(r),
        r.hasManifest ? null : chip("bad", "sin plugin.json")),
      r.description ? h("span", { class: "muted small" }, r.description) : null,
      r.modules.length ? h("span", { class: "muted small mono ellip", title: r.modules.join(", ") }, `módulos: ${r.modules.join(", ")}`) : null),
    h("div", { class: "mcp-actions" }, btn(r.loaded ? "Desactivar" : "Activar", () => A.modToggle(r.name, !r.loaded), { small: true, disabled: !r.hasManifest && !r.loaded })));

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Mods"),
      h("p", { class: "muted" }, "Mods de Claude Code (carpetas de claude/mods/). install.ps1 enlaza cada carpeta con .claude-plugin/plugin.json y claude/settings.json las carga con CLAUDE_CODE_PLUGIN_DIRS."))),
    notice("info", h("span", null, harnessLabel("cl"), " Los mods son solo de Claude Code. Activar o desactivar edita solo esa variable de entorno; el código del mod se desarrolla en el repo. Surte efecto al reiniciar Claude Code; un mod nuevo necesita además «Enlazar».")),
    error ? notice("bad", `No se pudo leer claude/settings.json: ${error}`) : null,
    orphans.length ? notice("warn", `CLAUDE_CODE_PLUGIN_DIRS carga rutas que no corresponden a ninguna carpeta de claude/mods: ${orphans.join(", ")}.`) : null,
    h("div", { class: "mcp-body" },
      h("section", { class: "panel" },
        h("div", { class: "panel-head" }, h("h2", null, "En el repo"), chip(modsPending(rows) ? "warn" : "ok", rows.length ? (modsPending(rows) ? "Con pendientes" : "Todo cargado y enlazado") : "Sin mods")),
        rows.length ? h("div", { class: "mcp-table" }, rows.map(row)) : h("p", { class: "muted small pad" }, S.cfgFiles ? "No hay carpetas en claude/mods." : "Leyendo el clon…"))));
}
