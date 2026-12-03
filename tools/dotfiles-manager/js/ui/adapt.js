// Bloque «Adaptar con Claude» de la hoja de confirmación. Solo aparece si el entorno permite usar Claude
// y el plan tiene pérdidas o avisos de compatibilidad. Nada se escribe sin pulsar «Aplicar».
import { h, append } from "./dom.js";
import { btn, notice } from "./components.js";
import { getSampler, adaptWithClaude, errorCopy, availableModels, MODELS, EFFORTS } from "../ai.js";

const TIER_LABEL = { quick: "rápido", default: "equilibrado", complex: "avanzado" };

// La elección se recuerda mientras la app está abierta (sin almacenamiento persistente).
const choice = { model: "auto", effort: "" };

const modelLabel = (id) => MODELS.find((m) => m.id === id)?.label || id;

/** Línea que dice qué respondió realmente y avisa si no se pudo usar el modelo pedido. */
function appliedInfo(applied) {
  const asked = MODELS.find((m) => m.id === choice.model) || MODELS[0];
  const effort = EFFORTS.find((e) => e.id === choice.effort);
  const who = applied.model ? modelLabel(applied.model) : `nivel ${TIER_LABEL[applied.tier] || applied.tier || "desconocido"}`;
  const text = `Respondió: ${who}${effort?.id ? ` · esfuerzo ${effort.label.toLowerCase()}` : ""}.`;
  const fallback = asked.id !== "auto" && applied.model !== asked.id;
  return { text, fallback: fallback ? `No se pudo usar ${asked.label} con tu cuenta; la plataforma usó el nivel ${TIER_LABEL[applied.tier] || "equivalente"} en su lugar.` : "" };
}

/** rerender(): vuelve a abrir la hoja con el plan ya modificado. */
export function adaptBox(plan, rerender) {
  if (!plan.adapt?.length || !(plan.adapted || plan.blocked || plan.warnings?.length)) return null;
  const box = h("div", { class: "ai-box", hidden: true });
  let ctl = null;
  let error = "";
  let models = MODELS;

  const revert = () => {
    const base = plan._base;
    if (!base) return;
    plan.ops = base.ops.map((o) => ({ ...o }));
    plan.warnings = base.warnings;
    plan.critical = base.critical;
    plan.blocked = base.blocked;
    plan.errors = base.errors;
    plan.adapted = false;
    plan.adaptNotes = [];
    plan.adaptInfo = null;
    rerender();
  };

  const run = async (sample) => {
    ctl = new AbortController();
    error = "";
    draw(sample, true);
    try {
      const results = [];
      for (const item of plan.adapt) results.push({ item, ...(await adaptWithClaude(sample, item, { signal: ctl.signal, choice })) });
      plan._base ??= { ops: plan.ops.map((o) => ({ ...o })), warnings: plan.warnings, critical: !!plan.critical, blocked: !!plan.blocked, errors: plan.errors };
      const notes = [];
      const critical = [];
      for (const { item, text, notes: n, criticalKeys } of results) {
        const op = plan.ops[item.opIndex];
        delete op.from; // el contenido ya no se copia del origen: lo escribe la app con el texto adaptado
        op.text = text;
        notes.push(...n);
        critical.push(...criticalKeys);
      }
      plan.adapted = true;
      plan.blocked = false; // cada resultado ya pasó validateOutput
      plan.errors = [];
      plan.adaptNotes = notes;
      plan.adaptInfo = appliedInfo(results[results.length - 1].applied);
      plan.warnings = [
        ...notes,
        ...(critical.length ? [`Claude propone claves de permisos o herramientas (${[...new Set(critical)].map((k) => `«${k}»`).join(", ")}): revísalas con cuidado antes de aplicar.`] : []),
      ];
      if (critical.length) plan.critical = true;
      rerender();
    } catch (e) {
      error = e?.code === "cancelled" ? "" : errorCopy(e);
      if (["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed"].includes(e?.code)) box.hidden = true;
      draw(sample, false);
    } finally { ctl = null; }
  };

  const select = (id, label, options, value, onChange, disabled) =>
    h("label", { class: "field-inline", for: id },
      h("span", { class: "muted small" }, label),
      h("select", { id, disabled, onchange: (e) => onChange(e.target.value) },
        options.map((o) => h("option", { value: o.id, selected: o.id === value ? true : null }, o.label))));

  function draw(sample, busy) {
    const count = plan.adapt.length;
    const asked = models.find((m) => m.id === choice.model) || models[0];
    box.replaceChildren();
    append(box, [
      h("strong", null, "Adaptar con Claude"),
      plan.adapted
        ? h("p", { class: "muted small" }, "El archivo se ha reescrito con Claude y pasó la validación de formato. Revisa el diff con «Ver cambio» antes de aplicar.")
        : h("p", { class: "muted small" }, `Claude puede intentar traducir lo que la conversión base descarta. Se enviará a Claude el contenido de ${count === 1 ? "1 archivo" : `${count} archivos`} (origen y, si existe, destino actual); consumirá tu uso de Claude.`),
      plan.adapted && plan.adaptInfo ? h("p", { class: "small" }, plan.adaptInfo.text) : null,
      plan.adapted && plan.adaptInfo?.fallback ? notice("warn", plan.adaptInfo.fallback) : null,
      plan.adapted ? null : h("div", { class: "row gap wrap" },
        select("ai-model", "Modelo", models, choice.model, (v) => { choice.model = v; draw(sample, false); }, busy),
        select("ai-effort", "Esfuerzo", EFFORTS, choice.effort, (v) => { choice.effort = v; draw(sample, false); }, busy)),
      plan.adapted ? null : h("p", { class: "muted small" }, asked.hint),
      error ? notice("bad", error) : null,
      h("div", { class: "row gap" },
        plan.adapted
          ? btn("Volver a la conversión base", revert, { small: true })
          : btn(busy ? "Adaptando…" : "Adaptar con Claude", () => run(sample), { small: true, iconName: "sync", busy }),
        busy ? btn("Cancelar", () => ctl?.abort(), { small: true }) : null),
    ]);
  }

  getSampler().then(async (sample) => {
    if (!sample) return;
    models = await availableModels(sample);
    if (!models.some((m) => m.id === choice.model)) choice.model = "auto";
    box.hidden = false;
    draw(sample, false);
  });
  return box;
}
