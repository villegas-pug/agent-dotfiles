// Panel «Ayuda de Claude»: diagnostica un bloqueo y propone pasos que la app ejecuta tras confirmación.
// Claude no ejecuta nada: sus pasos pasan por el validador de rescue.js y por la hoja de confirmación.
import { h, append } from "./dom.js";
import { btn, notice, chip, mountSheet, closeSheet, setSheetBusy } from "./components.js";
import { aiPicker } from "./ai-picker.js";
import { getSampler, diagnose, errorCopy, availableModels, describeApplied, aiChoice, MODELS } from "../ai.js";
import { buildRescuePlan } from "../rescue.js";

const RISK = {
  read: ["info", "solo lectura"],
  safe: ["ok", "conserva el trabajo"],
  destructive: ["bad", "descarta trabajo"],
  install: ["warn", "instala software"],
  edit: ["warn", "edita un archivo"],
  unlink: ["warn", "quita un enlace"],
};

/**
 * failure: { source, title, error, command? }.
 * collect(): Promise<snapshot> (solo lectura). apply(plan): abre la hoja de confirmación con el plan.
 */
export function openRescue({ failure, collect, apply, repo, platform, action = null }) {
  let ctl = null;
  let busy = false;
  let error = "";
  let result = null; // { plan, applied }
  let models = MODELS;
  let sample = null;
  let sampleChecked = false;
  const body = h("div", { class: "sheet-body" });

  const analyze = async () => {
    ctl = new AbortController();
    busy = true; error = ""; result = null;
    draw();
    setSheetBusy(true, "Claude está analizando el bloqueo… Puede tardar un poco; usa «Cancelar» si quieres detenerlo.");
    try {
      const snapshot = await collect();
      const reply = await diagnose(sample, { failure, snapshot, platform }, { signal: ctl.signal, choice: aiChoice });
      result = { plan: buildRescuePlan(reply, snapshot, repo, platform), applied: reply.applied };
    } catch (e) {
      error = e?.code === "cancelled" ? "" : errorCopy(e);
    } finally { ctl = null; busy = false; setSheetBusy(false); draw(); }
  };

  const stepRow = (s) => {
    const [kind, text] = s.ok ? RISK[s.risk] : ["bad", "descartado"];
    return h("li", { class: "rescue-step" },
      h("div", { class: "row gap" }, chip(kind, text), h("code", { class: "pre" }, s.label)),
      s.ok ? (s.why ? h("p", { class: "muted small" }, s.why) : null) : h("p", { class: "small" }, `No permitido: ${s.reason}`));
  };

  function draw() {
    const plan = result?.plan;
    const runnable = plan?.ops.length || 0;
    const info = result ? describeApplied(result.applied) : null;
    body.replaceChildren();
    append(body, [
      notice("bad", failure.title, h("code", { class: "pre" }, failure.error)),
      !sampleChecked ? h("p", { class: "muted" }, "Comprobando si Claude está disponible…")
        : !sample ? notice("info", "Claude no está disponible en este entorno. Puedes resolverlo a mano; el error de arriba indica qué falló.") : [
          h("div", { class: "ai-box" },
            h("strong", null, "Ayuda de Claude"),
            h("p", { class: "muted small" }, "Se enviará a Claude el error, el estado de git (ramas, commits y nombres de archivos modificados, nunca su contenido; solo si el error es de enlazado, también el script install.ps1 del repo) y el sistema operativo. Consumirá tu uso de Claude. Claude solo propone pasos: tú los revisas y confirmas antes de que se ejecute nada."),
            aiPicker({ models, disabled: busy, onChange: draw, idPrefix: "rescue" }),
            h("div", { class: "row gap" },
              btn(busy ? "Analizando…" : result ? "Analizar de nuevo" : "Analizar con Claude", analyze, { small: true, iconName: "sync", busy, disabled: busy }),
              busy ? btn("Cancelar", () => ctl?.abort(), { small: true }) : null)),
          error ? notice("bad", error) : null,
        ],
      result ? [
        info ? h("p", { class: "small" }, info.text) : null,
        info?.fallback ? notice("warn", info.fallback) : null,
        plan.diagnosis ? h("div", { class: "rescue-diagnosis" }, h("h3", null, "Diagnóstico"), h("p", null, plan.diagnosis)) : null,
        plan.notes.map((n) => notice("info", n)),
        plan.steps.length ? h("div", null, h("h3", null, "Pasos propuestos"), h("ol", { class: "plain-list rescue-steps" }, plan.steps.map(stepRow)))
          : notice("info", "Claude no propone ejecutar nada desde la app."),
      ] : null,
    ]);
    footer.replaceChildren();
    append(footer, [btn("Cerrar", closeSheet),
      action ? btn(action.label, () => { closeSheet(); action.run(); }, { variant: runnable ? "" : "primary" }) : null,
      runnable ? btn(`Revisar y aplicar ${runnable} ${runnable === 1 ? "paso" : "pasos"}`, () => { closeSheet(); apply(plan); }, { variant: "primary" }) : null]);
  }

  const footer = h("footer");
  const panel = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "rescue-title" },
    h("header", null, h("div", null, h("h2", { id: "rescue-title" }, "Pedir ayuda a Claude"), h("p", { class: "muted" }, failure.title))),
    body, footer);
  mountSheet(panel);
  draw();

  getSampler().then(async (s) => {
    sample = s;
    if (s) {
      models = await availableModels(s);
      if (!models.some((m) => m.id === aiChoice.model)) aiChoice.model = "auto";
    }
    sampleChecked = true;
    draw();
  });
}
