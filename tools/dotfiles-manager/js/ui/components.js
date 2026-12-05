// Componentes reutilizables: chips, marcadores de harness, botones, diff, toasts y hoja de confirmación.
import { h, icon, append } from "./dom.js";
import { diffLines, sideBySide, collapse, diffStats } from "../diff.js";
import { summarize, VERB_LABEL } from "../ops.js";

export const chip = (sev, text) => h("span", { class: `chip ${sev}` }, text);

export const HARNESS_CODE = { oc: "OC", cx: "CX", cl: "CC" };
export const HARNESS_NAME = { oc: "OpenCode", cx: "Codex", cl: "Claude Code" };

/** state: ok | missing | diff | na | link-ok | link-bad | unknown */
export function mark(h_, state, title) {
  const label = `${HARNESS_NAME[h_]}: ${title}`;
  return h("span", { class: `mark h-${h_} m-${state}`, title: label, role: "img", "aria-label": label },
    icon(h_, 15),
    state === "link-ok" || state === "link-bad" ? icon("link", 11) : null,
    state === "missing" ? h("span", { class: "mark-x", "aria-hidden": "true" }) : null);
}

/** Icono + nombre del harness, para menús, selectores y casillas. */
export const harnessLabel = (h_, short = false) =>
  h("span", { class: `hlabel h-${h_}` }, icon(h_, 15), h("span", null, short ? HARNESS_CODE[h_] : HARNESS_NAME[h_]));

/** Cabecera de columna con el icono del harness. */
export const harnessHead = (h_) => h("span", { class: `hhead h-${h_}`, title: HARNESS_NAME[h_] }, icon(h_, 16), h("span", { class: "sr-only" }, HARNESS_NAME[h_]));

/** Harness al que pertenece una ruta de destino (~/.claude, ~/.codex, ~/.config/opencode). */
export const harnessOfPath = (p = "") => /[\\/]\.claude([\\/]|$)/.test(p) ? "cl" : /[\\/]\.codex([\\/]|$)/.test(p) ? "cx" : /opencode/i.test(p) ? "oc" : null;

/**
 * Lista paginada que ocupa el alto disponible: main.js mide .paged-body y fija S.pageSize[key].
 * rowH es la altura fija de cada fila en píxeles.
 */
export function pager({ key, items, rowH, S, onPage, renderRow, emptyNode = null, cls = "" }) {
  const size = Math.max(1, S.pageSize[key] || 8);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.max(0, S.page[key] || 0), pages - 1);
  const slice = items.slice(page * size, page * size + size);
  const body = h("div", { class: `paged-body ${cls}`.trim(), style: `--rowh:${rowH}px`, role: "list" },
    slice.length ? slice.map(renderRow) : emptyNode);
  const foot = items.length > size
    ? h("div", { class: "pager" },
        h("span", { class: "muted small" }, `${page * size + 1}–${Math.min(items.length, (page + 1) * size)} de ${items.length}`),
        h("span", { class: "grow" }),
        btn("Anterior", () => onPage(key, page - 1), { small: true, iconName: "left", disabled: page === 0 }),
        h("span", { class: "small page-num" }, `${page + 1} / ${pages}`),
        btn("Siguiente", () => onPage(key, page + 1), { small: true, iconName: "right", disabled: page >= pages - 1 }))
    : null;
  return h("div", { class: "paged", "data-key": key, "data-rowh": String(rowH) }, body, foot);
}

export function btn(label, onClick, { variant = "", iconName = null, busy = false, disabled = false, title = null, small = false } = {}) {
  return h("button", {
    class: `btn ${variant} ${small ? "small" : ""} ${["oc", "cx", "cl"].includes(iconName) ? `h-${iconName}` : ""}`.trim(),
    type: "button",
    onclick: onClick,
    disabled: disabled || busy,
    "aria-busy": busy ? "true" : null,
    title,
  }, busy ? h("span", { class: "spinner", "aria-hidden": "true" }) : iconName ? icon(iconName, small ? 14 : 16) : null, h("span", null, label));
}

export function segmented(options, value, onChange, label) {
  return h("div", { class: "segmented", role: "radiogroup", "aria-label": label },
    options.map(([id, text]) => h("button", {
      type: "button", role: "radio", "aria-checked": String(value === id), class: value === id ? "on" : "",
      onclick: () => onChange(id),
    }, text)));
}

export function empty(title, text, action) {
  return h("div", { class: "empty" }, h("strong", null, title), text ? h("p", null, text) : null, action || null);
}

export const skeleton = (rows = 6) => h("div", { class: "skeleton-list", "aria-busy": "true", "aria-label": "Cargando" },
  Array.from({ length: rows }, (_, i) => h("div", { class: "skeleton-row", style: `--w:${55 + ((i * 17) % 40)}%` })));

export function notice(kind, text, ...extra) {
  return h("div", { class: `notice ${kind}`, role: kind === "bad" ? "alert" : null }, icon(kind === "info" ? "alert" : "alert", 16), h("div", null, text, ...extra));
}

/* ---------- diff lado a lado ---------- */

/** Si la etiqueta nombra un harness, la muestra con su icono. */
const sideLabel = (text) => {
  const code = Object.keys(HARNESS_NAME).find((k) => HARNESS_NAME[k] === text);
  return code ? harnessLabel(code) : text;
};

export function diffView(before, after, labelL, labelR) {
  const ops = diffLines(before ?? "", after ?? "");
  if (!ops) return notice("warn", "El archivo es demasiado grande para mostrar el diff aquí. Ábrelo en tu editor.");
  const rows = sideBySide(ops);
  const stats = diffStats(rows);
  const wrap = h("div", { class: "diff2" });
  if (!stats.changed) return h("div", { class: "diff-same" }, icon("check", 16), "Contenido idéntico en las dos versiones.");
  const cell = (side, kind) => side
    ? [h("span", { class: `ln ${kind}` }, String(side.n)), h("span", { class: `code ${kind}` }, side.text || " ")]
    : [h("span", { class: "ln blank" }, ""), h("span", { class: "code blank" }, "")];
  for (const r of collapse(rows)) {
    if (r.gap) { wrap.append(h("div", { class: "gap" }, `${r.gap} líneas iguales`)); continue; }
    const lk = r.type === "del" || r.type === "change" ? "del" : "";
    const rk = r.type === "add" || r.type === "change" ? "add" : "";
    wrap.append(h("div", { class: `drow ${r.type === "same" ? "" : "chg"}` }, cell(r.l, lk), cell(r.r, rk)));
  }
  const jump = () => {
    const rowsEl = [...wrap.querySelectorAll(".drow.chg")];
    const top = wrap.scrollTop + 8;
    const next = rowsEl.find((el) => el.offsetTop > top + 4) || rowsEl[0];
    if (next) wrap.scrollTo({ top: next.offsetTop - 24, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  return h("div", { class: "diff-box" },
    h("div", { class: "diff-bar" },
      h("span", { class: "stats" }, h("span", { class: "minus" }, `−${stats.removed}`), h("span", { class: "plus" }, `+${stats.added}`)),
      btn("Siguiente cambio", jump, { small: true, iconName: "next" })),
    // Misma cuadrícula que .drow: cada etiqueta queda sobre la columna de código de su lado.
    h("div", { class: "diff-cols" },
      h("span", { class: "ln" }), h("span", { class: "side" }, sideLabel(labelL)),
      h("span", { class: "ln" }), h("span", { class: "side" }, sideLabel(labelR))),
    wrap);
}

/* ---------- toasts ---------- */

const toastRoot = () => document.getElementById("toast-root");

export function toast(text, kind = "ok", action = null) {
  const el = h("div", { class: `toast ${kind}`, role: "status" },
    icon(kind === "ok" ? "check" : "alert", 16), h("span", null, text),
    action ? h("button", { class: "link-btn", type: "button", onclick: () => { action.run(); el.remove(); } }, action.label) : null,
    h("button", { class: "icon-btn", type: "button", "aria-label": "Cerrar aviso", onclick: () => el.remove() }, icon("close", 14)));
  toastRoot().append(el);
  setTimeout(() => el.remove(), kind === "ok" ? 6000 : 12000);
}

/* ---------- hoja de confirmación de planes ---------- */

let sheetCleanup = null;
let sheetBusy = false;

/**
 * Marca la hoja abierta como «trabajando»: muestra barra y aviso de progreso, deshabilita cabecera y pie,
 * y hace que Escape, el velo y el botón de cerrar no la cierren hasta que termine (closeSheet({ force })).
 */
export function setSheetBusy(on, text = "") {
  sheetBusy = on;
  const panel = document.querySelector("#sheet-root .sheet");
  if (!panel) return;
  panel.classList.toggle("busy", on);
  panel.setAttribute("aria-busy", String(on));
  panel.querySelectorAll(":scope > .sheet-progress, :scope > .sheet-status").forEach((el) => el.remove());
  for (const el of panel.querySelectorAll(":scope > footer, :scope > header .icon-btn")) el.inert = on;
  if (!on) return;
  panel.prepend(h("div", { class: "sheet-progress", "aria-hidden": "true" }));
  panel.insertBefore(h("div", { class: "sheet-status", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", null, text)),
    panel.querySelector(":scope > footer"));
}

/** Cierra la hoja. Mientras hay trabajo en curso no hace nada, salvo con { force: true }. */
export function closeSheet({ force = false } = {}) {
  if (sheetBusy && !force) return;
  sheetBusy = false;
  const root = document.getElementById("sheet-root");
  root.replaceChildren();
  sheetCleanup?.();
  sheetCleanup = null;
}

/**
 * plan: { title, ops, warnings, notes, critical, preview }
 * opts: { loadPreview(op) -> {before, after}, onApply() -> Promise, extra: Node, confirmText }
 */
export function openSheet(plan, { loadPreview, onApply, extra = null, confirmText = null, onRescue = null, recover = null } = {}) {
  const root = document.getElementById("sheet-root");
  const sum = summarize(plan);
  const errorBox = h("div");
  let ack = !plan.critical;
  const apply = btn(confirmText || `Aplicar ${sum.total} ${sum.total === 1 ? "cambio" : "cambios"}`, null, { variant: "primary" });
  const blocked = !!plan.blocked;
  apply.disabled = !ack || !sum.total || blocked;
  apply.addEventListener("click", async () => {
    apply.disabled = true;
    apply.setAttribute("aria-busy", "true");
    apply.prepend(h("span", { class: "spinner", "aria-hidden": "true" }));
    errorBox.replaceChildren();
    setSheetBusy(true, "Aplicando los cambios… No cierres esta ventana hasta que termine.");
    try {
      await onApply();
      closeSheet({ force: true });
    } catch (e) {
      setSheetBusy(false);
      apply.removeAttribute("aria-busy");
      apply.querySelector(".spinner")?.remove();
      apply.disabled = false;
      errorBox.replaceChildren();
      append(errorBox, [
        notice("bad", e.op ? `Falló en «${e.op.rel || e.op.label}» (${e.done} de ${sum.total} aplicados): ` : "No se pudo aplicar: ", h("code", { class: "pre" }, String(e.message || e))),
        recover?.(e) ? btn(recover(e).label, () => { closeSheet(); recover(e).run(); }, { small: true, variant: "primary" }) : null,
        onRescue ? btn("Pedir ayuda a Claude", () => { closeSheet(); onRescue(e, plan); }, { small: true, iconName: "sync" }) : null]);
      apply.focus();
    }
  });

  const opRow = (op) => {
    const detail = h("div", { class: "op-detail" });
    let open = false;
    const canPreview = loadPreview && (op.verb === "create" || op.verb === "replace");
    const toggle = async () => {
      open = !open;
      row.setAttribute("aria-expanded", String(open));
      if (!open) return detail.replaceChildren();
      detail.replaceChildren(h("p", { class: "muted" }, "Cargando vista previa…"));
      try {
        const { before, after } = await loadPreview(op);
        detail.replaceChildren(diffView(before, after, op.verb === "create" ? "No existe" : "Actual", "Después"));
      } catch (e) { detail.replaceChildren(notice("bad", String(e.message || e))); }
    };
    const row = h("div", { class: `op ${op.verb}` },
      h("span", { class: `verb v-${op.verb}` }, VERB_LABEL[op.verb]),
      h("span", { class: "op-path" }, op.rel || op.label || op.path),
      canPreview ? h("button", { class: "link-btn", type: "button", onclick: toggle }, "Ver cambio") : null);
    return h("div", null, row, detail);
  };

  const panel = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "sheet-title" },
    h("header", null,
      h("div", null, h("h2", { id: "sheet-title" }, plan.title), h("p", { class: "muted" }, sum.text)),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Cancelar", onclick: closeSheet }, icon("close", 18))),
    h("div", { class: "sheet-body" },
      blocked ? notice("bad", "El resultado no es válido para el harness destino, por eso no se puede aplicar:", h("ul", { class: "plain-list" }, plan.errors.map((e) => h("li", null, e)))) : null,
      (plan.warnings || []).map((w) => notice("warn", w)),
      (plan.notes || []).map((n) => notice("info", n)),
      plan.preview?.length ? h("div", { class: "dry" }, h("h3", null, plan.previewTitle || "Simulación de install.ps1"),
        plan.preview.map((l) => h("div", { class: "dry-line" }, chip(l.verb.startsWith("would") ? "warn" : "ok", l.label), h("span", { class: "op-path" }, l.target)))) : null,
      extra,
      plan.critical ? h("label", { class: "ack" }, h("input", { type: "checkbox", id: "ack-critical", onchange: (e) => { ack = e.target.checked; apply.disabled = !ack || blocked; } }),
        plan.ackText || "Entiendo que cambian o se pierden controles de permisos o herramientas y revisaré el resultado.") : null,
      sum.total ? h("div", { class: "ops" }, plan.ops.map(opRow)) : notice("info", "No hay nada que aplicar."),
      errorBox),
    h("footer", null, btn("Cancelar", closeSheet), apply));

  mountSheet(panel, apply);
}

/** Muestra un panel modal con velo, cierre con Escape y foco inicial. Lo usan la hoja de planes y la ayuda de Claude. */
export function mountSheet(panel, focusEl = null) {
  const root = document.getElementById("sheet-root");
  sheetCleanup?.();
  sheetBusy = false;
  root.replaceChildren(h("div", { class: "scrim", onclick: closeSheet }), panel);
  const onKey = (e) => { if (e.key === "Escape") closeSheet(); };
  document.addEventListener("keydown", onKey);
  sheetCleanup = () => document.removeEventListener("keydown", onKey);
  focusEl?.focus();
}
