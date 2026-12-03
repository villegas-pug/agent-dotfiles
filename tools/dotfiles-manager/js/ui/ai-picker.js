// Selectores de modelo y esfuerzo, compartidos por «Adaptar con Claude» y la ayuda ante bloqueos.
import { h } from "./dom.js";
import { aiChoice, EFFORTS, MODELS } from "../ai.js";

/**
 * Devuelve los nodos (fila de selectores y línea de ayuda). onChange() se llama tras cada cambio
 * para que quien la usa se redibuje. idPrefix evita ids repetidos si hay dos a la vez.
 */
export function aiPicker({ models = MODELS, disabled = false, onChange, idPrefix = "ai" }) {
  const asked = models.find((m) => m.id === aiChoice.model) || models[0];
  const select = (suffix, label, options, value, set) =>
    h("label", { class: "field-inline", for: `${idPrefix}-${suffix}` },
      h("span", { class: "muted small" }, label),
      h("select", { id: `${idPrefix}-${suffix}`, disabled, onchange: (e) => { set(e.target.value); onChange(); } },
        options.map((o) => h("option", { value: o.id, selected: o.id === value ? true : null }, o.label))));
  return [
    h("div", { class: "row gap wrap" },
      select("model", "Modelo", models, aiChoice.model, (v) => { aiChoice.model = v; }),
      select("effort", "Esfuerzo", EFFORTS, aiChoice.effort, (v) => { aiChoice.effort = v; })),
    h("p", { class: "muted small" }, asked.hint),
  ];
}
