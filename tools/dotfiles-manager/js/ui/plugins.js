// Menú «Plugins»: los de cada harness en su archivo del repo, los mercados de Claude Code y lo que solo existe en este equipo.
// Recibe el estado (S) y las acciones (A); no escribe en disco: todo cambio pasa por un plan confirmado.
import { h } from "./dom.js";
import { chip, btn, notice, harnessLabel } from "./components.js";
import { openForm } from "./form.js";
import { PLUGIN_HARNESS, PLUGIN_FILES, readPlugins, readMarketplaces, pluginDiff, validatePlugin, validateMarketplace } from "../plugins.js";
import { plural } from "../util.js";

const ID_HINT = { cl: "plugin@mercado, p. ej. postman@claude-plugins-official", cx: "plugin@mercado, p. ej. claude-mem@thedotmack", oc: "paquete npm, p. ej. @tarquinen/opencode-dcp@latest" };

function safeRead(k, text) {
  try { return { map: readPlugins(k, text), error: null }; } catch (e) { return { map: new Map(), error: String(e.message || e) }; }
}

/** Plugins de este equipo que el repo no tiene o tiene distintos (insignia del menú lateral). */
export function pluginsPending(S) {
  if (!S.cfgFiles || !S.cfgMachine) return 0;
  return PLUGIN_HARNESS.reduce((n, k) => n + pluginDiff(safeRead(k, S.cfgFiles.texts[k]).map, safeRead(k, S.cfgMachine.texts[k]).map).length, 0);
}

export function pluginsView(S, A) {
  const files = S.cfgFiles;

  const pluginRow = (k) => (p) => h("div", { class: "cfg-row" },
    h("div", { class: "mcp-name" },
      h("strong", { class: "ellip", title: p.id }, p.id),
      k === "oc" ? null : chip(p.enabled ? "ok" : "info", p.enabled ? "activo" : "desactivado"),
      p.managed ? chip("info", "lo gestiona Codex") : null),
    h("div", { class: "mcp-actions" },
      k === "oc" ? null : btn(p.enabled ? "Desactivar" : "Activar", () => A.pluginToggle(k, p.id), { small: true, disabled: p.managed }),
      btn("Quitar", () => A.pluginRemove(k, p.id), { small: true, disabled: p.managed })));

  const harnessPanel = (k) => {
    const { map, error } = files ? safeRead(k, files.texts[k]) : { map: new Map(), error: null };
    return h("section", { class: "panel" },
      h("div", { class: "panel-head" }, harnessLabel(k), h("span", { class: "muted small mono" }, PLUGIN_FILES[k]), h("span", { class: "grow" }),
        btn("Añadir plugin", () => A.pluginForm(k), { small: true, iconName: "plus" })),
      error ? notice("bad", `No se pudo leer ${PLUGIN_FILES[k]}: ${error}`) : null,
      map.size ? h("div", { class: "mcp-table" }, [...map.values()].map(pluginRow(k))) : h("p", { class: "muted small pad" }, files ? "Sin plugins en el repo." : "Leyendo el clon…"));
  };

  let markets = new Map();
  let marketError = null;
  try { markets = files ? readMarketplaces(files.texts.cl) : markets; } catch (e) { marketError = String(e.message || e); }
  const marketPanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", null, "Mercados de Claude Code"), h("span", { class: "grow" }), btn("Añadir mercado", A.marketForm, { small: true, iconName: "plus" })),
    marketError ? notice("bad", marketError) : null,
    markets.size ? h("div", { class: "mcp-table" }, [...markets.values()].map((m) => h("div", { class: "cfg-row" },
      h("div", { class: "mcp-name" }, h("strong", null, m.name), m.editable ? h("span", { class: "muted small mono" }, `github:${m.repo}`) : chip("info", "origen no editable")),
      h("div", { class: "mcp-actions" }, btn("Quitar", () => A.marketRemove(m.name), { small: true, disabled: !m.editable })))))
      : h("p", { class: "muted small pad" }, "Sin mercados propios en el repo."));

  const diffs = S.cfgMachine ? PLUGIN_HARNESS.flatMap((k) => pluginDiff(safeRead(k, files?.texts[k]).map, safeRead(k, S.cfgMachine.texts[k]).map).map((d) => ({ ...d, h: k }))) : [];
  const machinePanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", null, "En este equipo"), S.cfgMachine ? chip(diffs.length ? "info" : "ok", diffs.length ? plural(diffs.length, "por importar", "por importar") : "Nada que importar") : chip("info", "Comprobando…")),
    diffs.length ? h("div", { class: "mcp-table" }, diffs.map((d) => h("div", { class: "cfg-row" },
      h("div", { class: "mcp-name" }, harnessLabel(d.h, true), h("strong", { class: "ellip", title: d.id }, d.id), chip(d.state === "new" ? "info" : "warn", d.state === "new" ? "no está en el repo" : "estado distinto al del repo")),
      h("div", { class: "mcp-actions" }, btn("Adoptar al repo", () => A.pluginAdopt(d), { small: true, iconName: "adopt" })))))
      : h("p", { class: "muted small pad" }, "Se leen ~/.claude/settings.json, ~/.codex/config.toml y ~/.config/opencode/opencode.jsonc. Los plugins «bundled» de Codex los gestiona su app y no se importan."));

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Plugins"),
      h("p", { class: "muted" }, "Plugins de Claude Code, Codex y OpenCode en los archivos del repo. No son portables entre harness: cada uno se gestiona por separado y cada cambio pide confirmación."))),
    notice("info", "La app solo edita la configuración: Claude Code instala o actualiza el plugin al abrirse y el cambio surte efecto al reiniciar el harness."),
    h("div", { class: "mcp-body" }, harnessPanel("cl"), marketPanel, harnessPanel("cx"), harnessPanel("oc"), machinePanel));
}

/** Alta de un plugin en el harness `k`. onSubmit(id, enabled). */
export function openPluginForm(k, taken, onSubmit) {
  openForm({
    title: "Añadir plugin", submitLabel: "Revisar cambios",
    fields: [
      { key: "id", label: "Identificador", type: "text", placeholder: ID_HINT[k], hint: ID_HINT[k] },
      ...(k === "oc" ? [] : [{ key: "enabled", label: "Activo", type: "checkbox", value: true }]),
    ],
    validate: (v) => [...validatePlugin(k, v.id), ...(taken.includes(v.id.trim()) ? [`«${v.id.trim()}» ya está en el repo.`] : [])],
    onSubmit: (v) => onSubmit(v.id.trim(), k === "oc" ? true : v.enabled),
  });
}

/** Alta de un mercado `github` de Claude Code. onSubmit(nombre, repo). */
export function openMarketForm(taken, onSubmit) {
  openForm({
    title: "Añadir mercado de Claude Code",
    fields: [
      { key: "name", label: "Nombre", type: "text", placeholder: "claude-code-mods" },
      { key: "repo", label: "Repositorio de GitHub", type: "text", placeholder: "propietario/nombre" },
    ],
    validate: (v) => [...validateMarketplace(v.name, v.repo), ...(taken.includes(v.name.trim()) ? [`Ya existe un mercado «${v.name.trim()}».`] : [])],
    onSubmit: (v) => onSubmit(v.name.trim(), v.repo.trim()),
  });
}
