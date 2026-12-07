// Formulario sencillo en una hoja: texto, lista desplegable y casilla. El plan se construye fuera, con el resultado validado.
import { h } from "./dom.js";
import { btn, notice, mountSheet, closeSheet } from "./components.js";

/**
 * fields: [{ key, label, type: "text"|"select"|"checkbox", value, options: [[valor, texto]], placeholder, hint, disabled }].
 * validate(valores) devuelve la lista de problemas; si está vacía se cierra la hoja y se llama a onSubmit(valores).
 */
export function openForm({ title, subtitle = "Después verás los cambios exactos y confirmarás antes de escribir.", fields, validate = () => [], onSubmit, submitLabel = "Revisar cambios" }) {
  const st = Object.fromEntries(fields.map((f) => [f.key, f.value ?? (f.type === "checkbox" ? false : "")]));
  const err = h("div");

  const control = (f) => {
    if (f.type === "checkbox") return h("label", { class: "field-inline" }, h("input", { type: "checkbox", checked: st[f.key], disabled: f.disabled, onchange: (e) => { st[f.key] = e.target.checked; } }), f.label);
    const input = f.type === "select"
      ? h("select", { disabled: f.disabled, onchange: (e) => { st[f.key] = e.target.value; } },
          f.options.map(([v, text]) => h("option", { value: v, selected: st[f.key] === v }, text)))
      : h("input", { type: "text", value: st[f.key], placeholder: f.placeholder, disabled: f.disabled, oninput: (e) => { st[f.key] = e.target.value; } });
    return h("div", { class: "field" }, h("label", null, f.label), input, f.hint ? h("p", { class: "field-msg" }, f.hint) : null);
  };

  const submit = () => {
    const problems = validate({ ...st });
    if (problems.length) { err.replaceChildren(notice("bad", h("ul", { class: "plain-list" }, problems.map((p) => h("li", null, p))))); return; }
    closeSheet();
    onSubmit({ ...st });
  };

  const panel = h("div", { class: "sheet form", role: "dialog", "aria-modal": "true", "aria-labelledby": "sheet-title" },
    h("header", null, h("div", null, h("h2", { id: "sheet-title" }, title), h("p", { class: "muted" }, subtitle)),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Cancelar", onclick: closeSheet }, "×")),
    h("div", { class: "sheet-body" }, fields.map(control), err),
    h("footer", null, btn("Cancelar", closeSheet), btn(submitLabel, submit, { variant: "primary" })));
  mountSheet(panel, panel.querySelector("input:not([disabled]), select:not([disabled])"));
}
