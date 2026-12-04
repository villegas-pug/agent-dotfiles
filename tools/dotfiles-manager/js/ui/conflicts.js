// Hoja «Resolver conflicto»: por cada archivo, el usuario elige entre la versión de GitHub y la suya.
// La app no mezcla ni edita texto: aplica la elección con git (ver conflicts.js) tras la confirmación habitual.
import { h, append } from "./dom.js";
import { btn, notice, chip, diffView, mountSheet, closeSheet } from "./components.js";

const WHAT = { rebase: "un rebase detenido", merge: "una fusión detenida", other: "una operación que dejó archivos sin resolver" };
// Con «other» no hay GitHub frente a tú: son lo confirmado en el clon frente a tus cambios pendientes.
const NAMES = { other: ["La confirmada en el clon", "La de tus cambios pendientes", "Clon", "Pendiente"] };

/** conflict: { kind, files: [{ path, code, text, remote, local }] }. onResolve(choices), onAbort(): abren el plan a confirmar. */
export function openConflicts({ conflict, onResolve, onAbort }) {
  const { kind, files } = conflict;
  const choices = {};
  const names = NAMES[kind] || ["La de GitHub", "La tuya", "GitHub", "Tuya"];
  const resolvable = files.filter((f) => f.text && f.remote != null && f.local != null);
  const blocked = files.filter((f) => !resolvable.includes(f));
  const body = h("div", { class: "sheet-body" });
  const footer = h("footer");

  const option = (f, side, title, text) => h("label", { class: "conflict-opt" },
    h("input", { type: "radio", name: `side-${f.path}`, onchange: () => { choices[f.path] = side; sync(); } }),
    h("div", null, h("strong", null, title), h("pre", { class: "conflict-text" }, preview(text))));

  const fileBlock = (f) => h("section", { class: "conflict-file" },
    h("div", { class: "row gap" }, h("code", { class: "pre" }, f.path), chip("warn", "en conflicto")),
    h("div", { class: "conflict-opts" },
      option(f, "remote", names[0], f.remote),
      option(f, "local", names[1], f.local)),
    h("details", null, h("summary", { class: "muted small" }, "Ver diferencias"), diffView(f.remote, f.local, names[2], names[3])));

  append(body, [
    notice("warn", `Hay ${WHAT[kind] || "una operación detenida"}: dos versiones cambiaron las mismas líneas de ${files.length === 1 ? "un archivo" : `${files.length} archivos`}. Elige cuál conservar de cada uno; la otra se descarta solo para ese archivo.`),
    resolvable.map(fileBlock),
    blocked.length ? notice("bad", "Estos conflictos no se pueden resolver desde la app (por ejemplo, un archivo borrado en un lado). Resuélvelos a mano o cancela la operación:",
      h("ul", { class: "plain-list" }, blocked.map((f) => h("li", null, h("code", { class: "pre" }, f.path))))) : null,
  ]);

  const done = () => resolvable.length && !blocked.length && resolvable.every((f) => choices[f.path]);
  function sync() {
    footer.replaceChildren();
    append(footer, [
      btn("Cerrar", closeSheet),
      kind === "other" ? null : btn(kind === "merge" ? "Cancelar la fusión" : "Cancelar el rebase", () => { closeSheet(); onAbort(); }),
      btn("Resolver y continuar", () => { closeSheet(); onResolve(resolvable.map((f) => ({ path: f.path, side: choices[f.path] }))); }, { variant: "primary", disabled: !done() })]);
  }

  const panel = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "conflict-title" },
    h("header", null, h("div", null, h("h2", { id: "conflict-title" }, "Resolver conflicto"), h("p", { class: "muted" }, `${files.length === 1 ? "1 archivo" : `${files.length} archivos`} en conflicto`))),
    body, footer);
  mountSheet(panel);
  sync();
}

function preview(text) {
  const lines = String(text).split("\n");
  return lines.length > 14 ? `${lines.slice(0, 14).join("\n")}\n… (${lines.length - 14} líneas más)` : text;
}
