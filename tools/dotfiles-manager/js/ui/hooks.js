// Menú «Hooks y permisos»: hooks y permisos de Claude Code, permisos de OpenCode y escalares de Codex (solo lectura).
// Recibe el estado (S) y las acciones (A); no escribe en disco: todo cambio pasa por un plan confirmado.
import { h } from "./dom.js";
import { chip, btn, notice, harnessLabel } from "./components.js";
import { openForm } from "./form.js";
import { HOOK_EVENTS, readHooks, validateHook, isWindowsCommand } from "../hooks.js";
import { CL_LISTS, CL_MODES, OC_ACTIONS, PERM_FILES, readClPerms, readOcPerms, readCxPerms, validateRule, validateOcPerm, isBroadRule } from "../perms.js";

const LIST_LABEL = { allow: "Permitidas (sin preguntar)", ask: "Preguntar", deny: "Denegadas" };
const LIST_SEV = { allow: "warn", ask: "info", deny: "ok" };

/** Lectura tolerante: un archivo ilegible se muestra como aviso, no rompe el menú. */
function attempt(fn, fallback) {
  try { return { value: fn(), error: null }; } catch (e) { return { value: fallback, error: String(e.message || e) }; }
}

export function hooksView(S, A) {
  const f = S.cfgFiles;
  const hooks = attempt(() => readHooks(f?.texts.cl), []);
  const cl = attempt(() => readClPerms(f?.texts.cl), { allow: [], ask: [], deny: [], defaultMode: "", skipDangerousPrompt: false });
  const oc = attempt(() => readOcPerms(f?.texts.oc), []);
  const cx = attempt(() => readCxPerms(f?.texts.cx), []);

  const hookRow = (r) => h("div", { class: "cfg-row" },
    h("div", { class: "mcp-sum" },
      h("div", { class: "mcp-name" }, h("strong", null, r.event), r.matcher ? h("span", { class: "muted small mono" }, r.matcher) : chip("info", "todos"),
        r.timeout ? h("span", { class: "muted small" }, `${r.timeout} s`) : null,
        r.known ? null : chip("warn", "evento desconocido"), r.editable ? null : chip("info", `solo lectura (${r.type})`),
        isWindowsCommand(r.command) ? chip("info", "Windows") : null),
      h("span", { class: "mono small ellip", title: r.command }, r.command || "(sin comando)")),
    h("div", { class: "mcp-actions" },
      btn("Editar", () => A.hookForm(r), { small: true, iconName: "edit", disabled: !r.editable }),
      btn("Quitar", () => A.hookRemove(r), { small: true })));

  const hooksPanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, harnessLabel("cl"), h("h2", null, "Hooks"), h("span", { class: "grow" }), btn("Añadir hook", () => A.hookForm(null), { small: true, iconName: "plus" })),
    notice("warn", "Un hook ejecuta su comando en cada sesión. Añadir o cambiar uno exige marcar una casilla de confirmación y el comando se ve completo en «Ver cambio»."),
    hooks.error ? notice("bad", `No se pudo leer claude/settings.json: ${hooks.error}`) : null,
    hooks.value.length ? h("div", { class: "mcp-table" }, hooks.value.map(hookRow)) : h("p", { class: "muted small pad" }, f ? "Sin hooks en claude/settings.json." : "Leyendo el clon…"));

  const ruleChip = (list, rule) => h("span", { class: "rule-chip" },
    h("span", { class: "mono small", title: rule }, rule), isBroadRule(rule) && list === "allow" ? chip("warn", "amplia") : null,
    h("button", { class: "icon-btn", type: "button", "aria-label": `Quitar ${rule}`, onclick: () => A.ruleRemove(list, rule) }, "×"));

  const listRow = (list) => h("div", { class: "cfg-row" },
    h("div", { class: "mcp-sum" }, h("div", { class: "mcp-name" }, h("strong", null, LIST_LABEL[list]), chip(LIST_SEV[list], String(cl.value[list].length))),
      cl.value[list].length ? h("div", { class: "rule-chips" }, cl.value[list].map((r) => ruleChip(list, r))) : h("span", { class: "muted small" }, "Sin reglas.")),
    h("div", { class: "mcp-actions" }, btn("Añadir regla", () => A.ruleForm(list), { small: true, iconName: "plus" })));

  const clPanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, harnessLabel("cl"), h("h2", null, "Permisos"), h("span", { class: "muted small mono" }, PERM_FILES.cl)),
    cl.error ? notice("bad", cl.error) : null,
    h("div", { class: "cfg-row" },
      h("div", { class: "mcp-name" }, h("strong", null, "Modo por defecto"),
        h("select", { "aria-label": "Modo por defecto de permisos", onchange: (e) => A.permMode(e.target.value) },
          [["", "(sin definir)"], ...CL_MODES.map((m) => [m, m])].map(([v, t]) => h("option", { value: v, selected: cl.value.defaultMode === v }, t))),
        cl.value.defaultMode === "bypassPermissions" ? chip("bad", "sin confirmaciones") : null),
      h("div")),
    cl.value.skipDangerousPrompt ? notice("warn", "skipDangerousModePermissionPrompt está activo: Claude Code no pide confirmar el modo peligroso. La app solo lo muestra; cámbialo a mano si quieres quitarlo.") : null,
    h("div", { class: "mcp-table" }, CL_LISTS.map(listRow)));

  const ocRow = (e) => h("div", { class: "cfg-row" },
    h("div", { class: "mcp-name" }, h("strong", null, e.tool), e.pattern !== null ? h("span", { class: "muted small mono" }, e.pattern) : chip("info", "toda la herramienta"),
      h("select", { "aria-label": `Acción de ${e.tool}`, onchange: (ev) => A.ocPermSet(e, ev.target.value) },
        OC_ACTIONS.map((a) => h("option", { value: a, selected: e.action === a }, a)))),
    h("div", { class: "mcp-actions" }, btn("Quitar", () => A.ocPermRemove(e), { small: true })));

  const ocPanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, harnessLabel("oc"), h("h2", null, "Permisos"), h("span", { class: "muted small mono" }, PERM_FILES.oc), h("span", { class: "grow" }),
      btn("Añadir permiso", () => A.ocPermForm(), { small: true, iconName: "plus" })),
    oc.error ? notice("bad", oc.error) : null,
    oc.value.length ? h("div", { class: "mcp-table" }, oc.value.map(ocRow)) : h("p", { class: "muted small pad" }, f ? "Sin permisos en opencode.jsonc." : "Leyendo el clon…"));

  const cxPanel = h("section", { class: "panel" },
    h("div", { class: "panel-head" }, harnessLabel("cx"), h("h2", null, "Aprobaciones y sandbox"), h("span", { class: "muted small mono" }, PERM_FILES.cx)),
    cx.error ? notice("bad", cx.error) : null,
    cx.value.length ? h("div", { class: "mcp-table" }, cx.value.map((e) => h("div", { class: "cfg-row" }, h("div", { class: "mcp-name" }, h("strong", { class: "mono" }, e.key), h("span", { class: "mono small" }, e.value)), h("div")))) : h("p", { class: "muted small pad" }, "Sin valores de aprobación o sandbox."),
    h("p", { class: "muted small pad" }, "Solo lectura: los valores admitidos los define Codex. Sus hooks son el interruptor [features] hooks y en OpenCode los hooks son plugins (ver menú Plugins)."));

  return h("div", { class: "page fit" },
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Hooks y permisos"),
      h("p", { class: "muted" }, "Hooks de Claude Code y reglas de permisos de Claude Code y OpenCode. Cada cambio muestra antes lo que se escribirá y pide confirmación; lo que quita protección o ejecuta código exige además una casilla."))),
    h("div", { class: "mcp-body" }, hooksPanel, clPanel, ocPanel, cxPanel));
}

const num = (s) => (String(s).trim() === "" ? null : Number(s));

/** Alta o edición de un hook de Claude Code. onSubmit({ event, matcher, command, timeout }). */
export function openHookForm({ initial = null }, onSubmit) {
  const edit = !!initial;
  openForm({
    title: edit ? `Editar hook de ${initial.event}` : "Añadir hook",
    fields: [
      { key: "event", label: "Evento", type: "select", value: initial?.event ?? "SessionStart", options: HOOK_EVENTS.map((e) => [e, e]), disabled: edit },
      { key: "matcher", label: "Matcher (opcional)", type: "text", value: initial?.matcher ?? "", placeholder: "p. ej. Bash o ^startup$ (vacío = todos)" },
      { key: "command", label: "Comando", type: "text", value: initial?.command ?? "", hint: "Se ejecuta en cada sesión. Una sola línea." },
      { key: "timeout", label: "Tiempo máximo en segundos (opcional)", type: "text", value: initial?.timeout ? String(initial.timeout) : "" },
    ],
    validate: (v) => validateHook({ ...v, command: v.command.trim(), timeout: num(v.timeout) }, { requireKnownEvent: !edit }),
    onSubmit: (v) => onSubmit({ event: v.event, matcher: v.matcher.trim(), command: v.command.trim(), timeout: num(v.timeout) }),
  });
}

/** Alta de una regla de permiso de Claude Code en `list`. onSubmit(regla). */
export function openRuleForm(list, existing, onSubmit) {
  openForm({
    title: `Añadir regla: ${LIST_LABEL[list]}`,
    fields: [{ key: "rule", label: "Regla", type: "text", placeholder: "Bash(npm run *)", hint: "«Herramienta» o «Herramienta(patrón)»." }],
    validate: (v) => [...validateRule(v.rule), ...(CL_LISTS.some((l) => existing[l].includes(v.rule.trim())) ? ["Esa regla ya existe en alguna lista."] : [])],
    onSubmit: (v) => onSubmit(v.rule.trim()),
  });
}

/** Alta de un permiso de OpenCode. onSubmit({ tool, pattern, action }). */
export function openOcPermForm(onSubmit) {
  openForm({
    title: "Añadir permiso de OpenCode",
    fields: [
      { key: "tool", label: "Herramienta", type: "text", placeholder: "bash, edit, skill…" },
      { key: "pattern", label: "Patrón (opcional)", type: "text", placeholder: "vacío = toda la herramienta" },
      { key: "action", label: "Acción", type: "select", value: "ask", options: OC_ACTIONS.map((a) => [a, a]) },
    ],
    validate: (v) => validateOcPerm({ tool: v.tool.trim(), pattern: v.pattern.trim() ? v.pattern.trim() : null, action: v.action }),
    onSubmit: (v) => onSubmit({ tool: v.tool.trim(), pattern: v.pattern.trim() ? v.pattern.trim() : null, action: v.action }),
  });
}
