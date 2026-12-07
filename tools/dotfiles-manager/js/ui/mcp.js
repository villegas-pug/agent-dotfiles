// Menú «MCP»: servidores de los tres harness (archivos del repo) y los que solo existen en este equipo.
// Recibe el estado (S) y las acciones (A); no escribe en disco: todo cambio pasa por un plan confirmado.
import { h } from "./dom.js";
import { chip, btn, notice, segmented, mountSheet, closeSheet, harnessLabel } from "./components.js";
import { MCP_HARNESS, MCP_FILES, mcpRows, machineDiff, maskValue, formatCommandLine, parseCommandLine, parseKv, formatKv, validateServer } from "../mcp.js";
import { plural } from "../util.js";

const SOURCE_LABEL = { oc: "~/.config/opencode/opencode.jsonc", cx: "~/.codex/config.toml", cl: "~/.claude.json (solo mcpServers de usuario)" };

/** Nº de MCP con versiones distintas entre harness (insignia del menú lateral). */
export function mcpPending(S) {
  return S.mcp?.servers ? mcpRows(S.mcp.servers).filter((r) => r.attention).length : 0;
}

/** Resumen legible; los valores de env y cabeceras salen enmascarados salvo que se pida mostrarlos. */
function summary(s, reveal) {
  const main = s.type === "http" ? s.url : [s.command, ...s.args].join(" ");
  const secrets = Object.entries(s.type === "http" ? s.headers : s.env).map(([k, v]) => `${k}=${reveal ? v : maskValue(v)}`).join("  ");
  return { main, secrets };
}

const kindChip = (s) => chip("info", s.type === "http" ? "remoto" : "local");

export function mcpView(S, A) {
  const mcp = S.mcp;
  const rows = mcp?.servers ? mcpRows(mcp.servers) : [];
  const errors = MCP_HARNESS.filter((k) => mcp?.errors?.[k]);
  const diff = S.mcpMachine?.servers ? machineDiff(mcp?.servers || {}, S.mcpMachine.servers) : [];
  const pending = rows.filter((r) => r.attention).length;

  const cell = (row, k) => {
    const state = row.cells[k];
    if (state === "missing") return h("div", { class: "mcp-cell" }, h("span", { class: "muted small" }, "—"), btn("Añadir", () => A.mcpCopy(row.name, row.refH, [k]), { small: true }));
    const off = !row.present[k].enabled && k !== "cl" ? chip("info", "desactivado") : null;
    if (state === "same") return h("div", { class: "mcp-cell" }, chip("ok", "igual"), off);
    return h("div", { class: "mcp-cell" }, chip("warn", "distinto"), off, btn("Igualar", () => A.mcpCopy(row.name, row.refH, [k]), { small: true, title: `Copiar la versión de ${row.refH === "oc" ? "OpenCode" : row.refH === "cx" ? "Codex" : "Claude Code"}` }));
  };

  const repoRow = (row) => {
    const { main, secrets } = summary(row.ref, S.mcpShow);
    return h("div", { class: "mcp-row" },
      h("div", { class: "mcp-name" }, h("strong", null, row.name), kindChip(row.ref)),
      h("div", { class: "mcp-sum" }, h("span", { class: "mono ellip", title: main }, main), secrets ? h("span", { class: "muted small mono ellip" }, secrets) : null),
      ...MCP_HARNESS.map((k) => cell(row, k)),
      h("div", { class: "mcp-actions" },
        btn("Editar", () => A.mcpForm(row.name), { small: true, iconName: "edit" }),
        btn(row.ref.enabled ? "Desactivar" : "Activar", () => A.mcpToggle(row.name), { small: true }),
        btn("Eliminar", () => A.mcpRemove(row.name), { small: true })));
  };

  const head = h("div", { class: "mcp-row mcp-head muted small" },
    h("span", null, "Servidor"), h("span", null, "Comando o URL"), ...MCP_HARNESS.map((k) => harnessLabel(k, true)), h("span", null));

  const repoPanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", null, "En el repo"), pending ? chip("warn", plural(pending, "con diferencias", "con diferencias")) : chip("ok", rows.length ? "Coinciden" : "Sin servidores")),
    ...errors.map((k) => notice("bad", `No se pudo leer ${MCP_FILES[k]}: ${mcp.errors[k]}`)),
    rows.length ? h("div", { class: "mcp-table" }, head, rows.map(repoRow))
      : h("p", { class: "muted small pad" }, mcp ? "No hay MCP en los archivos del repo. Añade uno o importa los de este equipo." : "Leyendo el clon…"));

  const machineRow = (d) => {
    const { main } = summary(d.server, false);
    return h("div", { class: "mcp-row mcp-machine" },
      h("div", { class: "mcp-name" }, harnessLabel(d.h, true), h("strong", null, d.name), kindChip(d.server)),
      h("div", { class: "mcp-sum" }, h("span", { class: "mono ellip", title: main }, main)),
      chip(d.state === "new" ? "info" : "warn", d.state === "new" ? "no está en el repo" : "distinto al del repo"),
      h("div", { class: "mcp-actions" }, btn("Adoptar al repo", () => A.mcpAdopt(d), { small: true, iconName: "adopt" })));
  };

  const machinePanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", null, "En este equipo"), S.mcpMachine?.servers ? chip(diff.length ? "info" : "ok", diff.length ? plural(diff.length, "por importar", "por importar") : "Nada que importar") : chip("info", "Comprobando…")),
    ...MCP_HARNESS.filter((k) => S.mcpMachine?.errors?.[k]).map((k) => notice("warn", `No se pudo leer ${SOURCE_LABEL[k]}: ${S.mcpMachine.errors[k]}`)),
    diff.length ? h("div", { class: "mcp-table" }, diff.map(machineRow))
      : h("p", { class: "muted small pad" }, `Se leen ${MCP_HARNESS.map((k) => SOURCE_LABEL[k]).join(", ")}. Los MCP de plugins y de claude.ai los gestiona cada app y no se importan.`));

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, "MCP"), h("p", { class: "muted" }, "Servidores MCP de OpenCode, Codex y Claude Code en los archivos del repo. Cada cambio muestra antes lo que se escribirá y pide confirmación.")),
      h("div", { class: "head-actions" },
        btn(S.mcpShow ? "Ocultar valores" : "Mostrar valores", A.mcpToggleReveal, { title: "Muestra u oculta los valores de variables y cabeceras en esta pantalla" }),
        btn("Añadir MCP", () => A.mcpForm(null), { variant: "primary", iconName: "plus" }))),
    notice("warn", "Las claves y cabeceras que escribas como valor directo se guardan en claro en los archivos del repo. Mantén el repositorio privado; para no exponerlas usa una referencia como ${NOMBRE}."),
    h("div", { class: "mcp-body" }, repoPanel, machinePanel));
}

/**
 * Formulario de alta y edición. `initial`: servidor neutro; `targets`: harness marcados.
 * onSubmit(server, targets) recibe el modelo validado; el plan se construye fuera.
 */
export function openMcpForm({ initial, targets, isNew, taken = [] }, onSubmit) {
  const st = {
    name: initial.name, type: initial.type, line: formatCommandLine([initial.command, ...initial.args].filter(Boolean)), url: initial.url,
    env: formatKv(initial.env, "="), headers: formatKv(initial.headers, ": "), enabled: initial.enabled, targets: new Set(targets), error: "",
  };

  const draw = () => {
    const err = h("div");
    const field = (label, control, hint) => h("div", { class: "field" }, h("label", null, label), control, hint ? h("p", { class: "field-msg" }, hint) : null);
    const text = (key, props = {}) => h("input", { type: "text", value: st[key], oninput: (e) => { st[key] = e.target.value; }, ...props });
    const area = (key, hint, rows = 4) => h("textarea", { class: "editor short", rows: String(rows), spellcheck: "false", placeholder: hint, value: st[key], oninput: (e) => { st[key] = e.target.value; } });

    const submit = () => {
      const server = {
        ...initial, name: st.name.trim(), type: st.type, enabled: st.enabled,
        command: "", args: [], env: {}, url: "", headers: {},
      };
      if (st.type === "http") { server.url = st.url.trim(); server.headers = parseKv(st.headers, ":"); }
      else { const [command = "", ...args] = parseCommandLine(st.line); server.command = command; server.args = args; server.env = parseKv(st.env, "="); }
      const problems = validateServer(server);
      if (isNew && taken.includes(server.name)) problems.push(`Ya existe un MCP llamado «${server.name}».`);
      if (!st.targets.size) problems.push("Elige al menos un harness.");
      if (problems.length) { err.replaceChildren(notice("bad", h("ul", { class: "plain-list" }, problems.map((p) => h("li", null, p))))); return; }
      closeSheet();
      onSubmit(server, [...st.targets]);
    };

    const panel = h("div", { class: "sheet form", role: "dialog", "aria-modal": "true", "aria-labelledby": "sheet-title" },
      h("header", null, h("div", null, h("h2", { id: "sheet-title" }, isNew ? "Añadir MCP" : `Editar ${initial.name}`),
        h("p", { class: "muted" }, "Después verás los cambios exactos y confirmarás antes de escribir.")),
        h("button", { class: "icon-btn", type: "button", "aria-label": "Cancelar", onclick: closeSheet }, "×")),
      h("div", { class: "sheet-body" },
        field("Nombre", text("name", { disabled: !isNew, placeholder: "p. ej. context7" })),
        field("Tipo", segmented([["stdio", "Comando local"], ["http", "Servidor remoto"]], st.type, (v) => { st.type = v; draw(); }, "Tipo de MCP")),
        st.type === "http"
          ? [field("URL", text("url", { placeholder: "https://servidor.example/mcp" })), field("Cabeceras (una por línea: Nombre: valor)", area("headers", "Authorization: Bearer ${TOKEN}"), "Puedes escribir el valor directo o una referencia ${VARIABLE}.")]
          : [field("Comando", text("line", { placeholder: "npx -y paquete@latest" }), "Primero el programa y luego sus argumentos; usa comillas si alguno lleva espacios."), field("Variables de entorno (una por línea: NOMBRE=valor)", area("env", "API_KEY=${API_KEY}"), "Puedes escribir el valor directo o una referencia ${VARIABLE}.")],
        h("label", { class: "field-inline" }, h("input", { type: "checkbox", checked: st.enabled, onchange: (e) => { st.enabled = e.target.checked; } }), "Activo (Claude Code no admite desactivar a nivel de usuario)"),
        h("fieldset", null, h("legend", null, "Escribir en"),
          MCP_HARNESS.map((k) => h("label", { class: "field-inline" }, h("input", { type: "checkbox", checked: st.targets.has(k), onchange: (e) => { if (e.target.checked) st.targets.add(k); else st.targets.delete(k); } }), harnessLabel(k, true), h("span", { class: "muted small" }, MCP_FILES[k])))),
        err),
      h("footer", null, btn("Cancelar", closeSheet), btn("Revisar cambios", submit, { variant: "primary" })));
    mountSheet(panel, panel.querySelector("input:not([disabled]), textarea"));
  };
  draw();
}
