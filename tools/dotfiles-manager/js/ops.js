// Planes de operaciones: la UI los muestra y solo se aplican tras confirmar.
// Reglas: lo que se reemplaza o elimina va a la papelera; se detiene en el primer error.
import { dirname } from "./util.js";

export const VERB_LABEL = {
  create: "Crear", replace: "Reemplazar", trash: "Mover a la papelera", unlink: "Quitar enlace", run: "Ejecutar",
};

export function summarize(plan) {
  const counts = {};
  for (const op of plan.ops) counts[op.verb] = (counts[op.verb] || 0) + 1;
  const parts = [];
  if (counts.create) parts.push(`crear ${counts.create}`);
  if (counts.replace) parts.push(`reemplazar ${counts.replace}`);
  if (counts.trash) parts.push(`mover a papelera ${counts.trash}`);
  if (counts.unlink) parts.push(`quitar ${counts.unlink} enlace${counts.unlink > 1 ? "s" : ""}`);
  if (counts.run) parts.push(`ejecutar ${counts.run} comando${counts.run > 1 ? "s" : ""}`);
  const text = parts.join(", ");
  return { counts, text: text ? text[0].toUpperCase() + text.slice(1) : "Sin cambios", total: plan.ops.length };
}

async function apply(host, op) {
  switch (op.verb) {
    case "create":
    case "replace":
      if (await host.exists(op.path)) await host.trash(op.path);
      await host.mkdirp(dirname(op.path));
      if (op.from) await host.copyFile(op.from, op.path);
      else await host.writeText(op.path, op.text);
      return null;
    case "trash":
      if (await host.exists(op.path)) await host.trash(op.path);
      return null;
    case "unlink":
      await host.unlink(op.path);
      return null;
    case "run": {
      const r = await host.exec(op.file, op.args, { cwd: op.cwd, input: op.input, timeout: op.timeout });
      if (r.code !== 0) throw new Error((r.err || r.out || `terminó con código ${r.code}`).trim());
      return r;
    }
    default:
      throw new Error(`Operación desconocida: ${op.verb}`);
  }
}

/** Aplica el plan en orden. onStep(op, estado, detalle) alimenta el registro de actividad. */
export async function execute(host, plan, onStep = () => {}) {
  const results = [];
  for (const op of plan.ops) {
    onStep(op, "start");
    try {
      const r = await apply(host, op);
      results.push({ op, ok: true, result: r });
      onStep(op, "ok", r);
    } catch (e) {
      onStep(op, "error", e);
      const err = new Error(String(e.message || e));
      err.op = op;
      err.done = results.length;
      throw err;
    }
  }
  return results;
}
