// Resolución de conflictos de git elegida por el usuario. Módulo puro: no accede al DOM ni al sistema.
// La app no edita archivos a mano: para cada uno conserva entera la versión de GitHub o la propia.
import { gitOp } from "./git.js";

export const SIDES = ["remote", "local"];

/** En un rebase «ours» es GitHub y «theirs» tu commit; en un merge es al revés. */
export const checkoutFlag = (kind, side) => ((kind === "merge") === (side === "local") ? "--ours" : "--theirs");

// «other»: conflictos sin operación en curso; basta marcar cada archivo como resuelto, no hay nada que continuar.
const CONTINUE = { rebase: ["rebase", "--continue"], merge: ["merge", "--continue"], other: null };

/** choices: [{ path, side: "remote" | "local" }]. Devuelve un plan para runPlan o lanza si algo no es válido. */
export function buildResolutionPlan(kind, repo, choices) {
  if (!(kind in CONTINUE)) throw new Error("No hay un rebase ni un merge en curso.");
  if (!choices.length) throw new Error("No hay archivos que resolver.");
  const ops = [];
  for (const { path, side } of choices) {
    if (!SIDES.includes(side)) throw new Error(`Falta elegir una versión para ${path}.`);
    if (!path || /[\0\r\n]/.test(path)) throw new Error("Ruta no válida.");
    const label = side === "remote" ? "la de GitHub" : "la tuya";
    ops.push(
      gitOp(repo, ["checkout", checkoutFlag(kind, side), "--", path], `conservar ${label}: ${path}`),
      gitOp(repo, ["add", "--", path], `git add ${path}`));
  }
  if (CONTINUE[kind]) ops.push(gitOp(repo, ["-c", "core.editor=true", ...CONTINUE[kind]], `git ${CONTINUE[kind].join(" ")}`));
  return {
    title: `Resolver ${choices.length === 1 ? "1 conflicto" : `${choices.length} conflictos`}`,
    ops,
    warnings: [],
    notes: ["Se conserva entera la versión elegida de cada archivo; la otra se descarta solo para ese archivo y sigue en el historial de git."],
  };
}

export const abortOp = (kind, repo) => gitOp(repo, [kind === "merge" ? "merge" : "rebase", "--abort"], `git ${kind === "merge" ? "merge" : "rebase"} --abort`);

/** Archivos que cambiaron en ambos lados desde su ancestro común: son los que tienen riesgo de chocar. Pura. */
export const overlap = (mine, theirs) => mine.filter((p) => theirs.includes(p));
