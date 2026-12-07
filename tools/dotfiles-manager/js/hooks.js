// Hooks de Claude Code (`hooks` de claude/settings.json). Módulo puro.
// Un hook ejecuta un comando en cada sesión: añadir o cambiar un `command` es siempre un cambio crítico.
import { readJsoncMember, updateJsoncMember } from "./cfg.js";

export const HOOKS_FILE = "claude/settings.json";
// Lista cerrada de eventos de Claude Code (contrastada con el esquema de settings.json): si el producto añade alguno, se amplía solo aquí.
export const HOOK_EVENTS = [
  "PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch", "Notification", "UserPromptSubmit", "UserPromptExpansion",
  "SessionStart", "SessionEnd", "Stop", "StopFailure", "Interrupt", "SubagentStart", "SubagentStop", "PreCompact", "PostCompact",
  "PreModelSwitch", "PostModelSwitch", "PermissionRequest", "PermissionDenied", "Setup", "TeammateIdle", "TaskCreated", "TaskCompleted",
  "Elicitation", "ElicitationResult", "ConfigChange", "WorktreeCreate", "WorktreeRemove", "InstructionsLoaded", "CwdChanged",
  "FileChanged", "DirectoryAdded", "MessageDisplay", "PreSkillShellCommand",
];
export const MAX_COMMAND = 2000;
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

/** Objeto `hooks` del archivo ({} si no existe). Lanza si el JSONC no es válido. */
export function readHooksObject(text) {
  const o = readJsoncMember(text, "hooks", {});
  return isObj(o) ? o : {};
}

/** Filas planas de un objeto `hooks`: { event, gi, hi, matcher, type, command, timeout, editable, known }. */
export function flattenHooks(hooks) {
  const rows = [];
  for (const [event, groups] of Object.entries(hooks)) {
    (Array.isArray(groups) ? groups : []).forEach((g, gi) => {
      (Array.isArray(g?.hooks) ? g.hooks : []).forEach((hk, hi) => {
        const type = hk?.type || "command";
        const command = typeof hk?.command === "string" ? hk.command : "";
        rows.push({
          event, gi, hi, matcher: typeof g.matcher === "string" ? g.matcher : "", type, command,
          timeout: Number.isFinite(hk?.timeout) ? hk.timeout : null,
          editable: type === "command" && typeof hk?.command === "string", known: HOOK_EVENTS.includes(event),
        });
      });
    });
  }
  return rows;
}

export const readHooks = (text) => flattenHooks(readHooksObject(text));

/* ================= mutaciones sobre el objeto `hooks` (devuelven una copia) ================= */

function groupFor(groups, matcher) {
  let g = groups.find((x) => (x.matcher || "") === matcher);
  if (!g) { g = { ...(matcher ? { matcher } : {}), hooks: [] }; groups.push(g); }
  return g;
}

/** Quita grupos y eventos que se quedaron sin hooks. */
function prune(hooks) {
  for (const [ev, groups] of Object.entries(hooks)) {
    const kept = (Array.isArray(groups) ? groups : []).filter((g) => Array.isArray(g?.hooks) && g.hooks.length);
    if (kept.length) hooks[ev] = kept; else delete hooks[ev];
  }
  return hooks;
}

const hookBody = ({ command, timeout }, base = {}) => ({ ...base, type: "command", command, ...(timeout ? { timeout } : {}) });

export function addHook(hooks, { event, matcher = "", command, timeout = null }) {
  const next = clone(hooks);
  next[event] = Array.isArray(next[event]) ? next[event] : [];
  groupFor(next[event], matcher).hooks.push(hookBody({ command, timeout }));
  return next;
}

export function removeHook(hooks, { event, gi, hi }) {
  const next = clone(hooks);
  next[event]?.[gi]?.hooks?.splice(hi, 1);
  return prune(next);
}

/** Cambia comando, tiempo máximo y matcher conservando las demás claves del hook. */
export function updateHook(hooks, ref, { matcher = "", command, timeout = null }) {
  const old = hooks[ref.event]?.[ref.gi]?.hooks?.[ref.hi];
  if (!old) return clone(hooks);
  const { timeout: _omit, ...rest } = old;
  const next = removeHook(hooks, ref);
  next[ref.event] = Array.isArray(next[ref.event]) ? next[ref.event] : [];
  groupFor(next[ref.event], matcher).hooks.push(hookBody({ command, timeout }, rest));
  return next;
}

/** Texto nuevo de settings.json con `hooks` reemplazado. El resto del archivo no cambia. */
export const writeHooks = (text, hooks) => updateJsoncMember(text ?? "", "hooks", () => hooks);

/* ================= validación y riesgo ================= */

export function validateHook({ event, matcher = "", command, timeout = null }, { requireKnownEvent = true } = {}) {
  const problems = [];
  if (requireKnownEvent && !HOOK_EVENTS.includes(event)) problems.push("Elige un evento válido de Claude Code.");
  if (!String(command || "").trim()) problems.push("Escribe el comando.");
  else if (/[\r\n]/.test(command)) problems.push("El comando debe ir en una sola línea.");
  else if (command.length > MAX_COMMAND) problems.push(`El comando supera ${MAX_COMMAND} caracteres.`);
  if (/[\r\n]/.test(matcher)) problems.push("El matcher debe ir en una sola línea.");
  if (timeout !== null && !(Number.isInteger(timeout) && timeout >= 1 && timeout <= 3600)) problems.push("El tiempo máximo es un entero de 1 a 3600 segundos.");
  return problems;
}

export const isWindowsCommand = (cmd) => /\b(powershell|pwsh)\b|\bcmd(\.exe)?\s+\/c\b|\.ps1\b|%[A-Za-z_]+%/i.test(String(cmd));

export function hookWarnings(command) {
  if (!isWindowsCommand(command)) return [];
  const short = command.length > 80 ? `${command.slice(0, 80)}…` : command;
  return [`El comando es específico de Windows y no funcionará en Linux ni macOS: ${short}`];
}

const commandsOf = (hooks) => new Set(flattenHooks(hooks).map((r) => r.command).filter(Boolean));

/** ¿El cambio introduce algún comando que no estaba antes? (añadir o editar un hook). */
export function hooksCritical(before, after) {
  const prev = commandsOf(before);
  return [...commandsOf(after)].some((c) => !prev.has(c));
}
