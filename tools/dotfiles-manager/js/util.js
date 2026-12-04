// Utilidades puras compartidas: rutas, gravedad y hashes.

export const norm = (p) => String(p).replace(/\\/g, "/");

export function join(...parts) {
  return parts
    .filter((p) => p !== "" && p != null)
    .map((x, i) => (i ? norm(x).replace(/^\/+|\/+$/g, "") : norm(x).replace(/\/+$/, "")))
    .join("/");
}

export const dirname = (p) => norm(p).replace(/\/[^/]*$/, "");
export const basename = (p) => norm(p).split("/").pop();

export function relTo(base, p) {
  const b = norm(base).replace(/\/+$/, "");
  const x = norm(p);
  return x.toLowerCase().startsWith(`${b.toLowerCase()}/`) ? x.slice(b.length + 1) : x;
}

export const RANK = { ok: 0, info: 1, warn: 2, bad: 3 };
export const worst = (...kinds) => kinds.filter(Boolean).reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");
export const needsAttention = (sev) => sev === "warn" || sev === "bad";

export const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const textHash = (t) => sha256Hex(new TextEncoder().encode(t));

/** Quita las secuencias de color ANSI que PowerShell añade a sus errores. */
export const stripAnsi = (text) => String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
