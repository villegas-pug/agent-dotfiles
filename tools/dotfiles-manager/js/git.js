// Git del clon. Todo se ejecuta con spawn y argumentos separados: sin shell, sin interpolar texto.
import { norm, join } from "./util.js";

/** Archivos del repo que la ayuda de Claude puede proponer editar (siempre con diff y confirmación). */
export const EDITABLE_FILES = ["install.ps1"];
const MAX_EDITABLE_TEXT = 60000;

export const HARNESS_REWRITTEN = ["claude/settings.json", "opencode/opencode.jsonc", "opencode/dcp.jsonc", "herdr/config.toml"];

export function parseStatusZ(out) {
  const parts = String(out).split("\0");
  const head = (parts.shift() || "").replace(/^## /, "");
  const hm = head.match(/^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/) || [];
  const info = hm[3] || "";
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const x = e[0];
    const y = e[1];
    const path = norm(e.slice(3));
    const orig = x === "R" || x === "C" ? norm(parts[++i] || "") : null;
    files.push({ x, y, path, orig, label: statusLabel(x, y) });
  }
  return {
    branch: hm[1] || "desconocida",
    upstream: hm[2] || "",
    ahead: Number((info.match(/ahead (\d+)/) || [])[1] || 0),
    behind: Number((info.match(/behind (\d+)/) || [])[1] || 0),
    gone: /gone/.test(info),
    files,
  };
}

export function statusLabel(x, y) {
  const c = `${x}${y}`;
  if (c === "??") return "nuevo";
  if (c.includes("D")) return "eliminado";
  if (c.includes("R")) return "renombrado";
  if (c.includes("A")) return "añadido";
  if (c.includes("U")) return "en conflicto";
  return "modificado";
}

export const parseOneline = (out) =>
  String(out).split(/\r?\n/).filter(Boolean).map((l) => ({ hash: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1) }));

/** Mensaje Conventional Commits en español a partir de las rutas cambiadas. */
export function suggestMessage(paths) {
  if (!paths.length) return "";
  const groups = { skills: new Set(), commands: new Set(), agents: new Set(), config: new Set(), other: new Set() };
  for (const p of paths) {
    let m;
    if ((m = p.match(/^(?:opencode|codex)\/skills\/([^/]+)/))) groups.skills.add(m[1]);
    else if ((m = p.match(/^(?:opencode|claude)\/commands\/([^/]+)\.md$/))) groups.commands.add(m[1]);
    else if ((m = p.match(/^(?:opencode|codex|claude)\/agents\/([^/.]+)/))) groups.agents.add(m[1]);
    else if (HARNESS_REWRITTEN.includes(p) || p === "AGENTS.md") groups.config.add(p.split("/").pop());
    else groups.other.add(p);
  }
  const list = (s) => [...s].slice(0, 3).join(", ") + (s.size > 3 ? ` y ${s.size - 3} más` : "");
  const only = (k) => Object.entries(groups).every(([g, s]) => g === k || !s.size);
  if (only("skills")) return `feat(skills): sincroniza ${list(groups.skills)}`;
  if (only("commands")) return `feat(commands): actualiza ${list(groups.commands)}`;
  if (only("agents")) return `feat(agents): actualiza ${list(groups.agents)}`;
  if (only("config")) return `chore(config): actualiza ${list(groups.config)}`;
  return `chore(dotfiles): actualiza ${paths.length} archivos`;
}

const git = (host, repo, args, opts = {}) => host.exec("git", ["-c", "core.quotepath=false", ...args], { cwd: repo, ...opts });

function check(r, what) {
  if (r.code !== 0) {
    const msg = (r.err || r.out || "").trim();
    if (/Authentication|could not read Username|Permission denied|403/i.test(msg)) {
      throw new Error(`${what}: GitHub rechazó las credenciales. Configura Git Credential Manager o una clave SSH en este equipo.\n${msg}`);
    }
    throw new Error(`${what}: ${msg || `código ${r.code}`}`);
  }
  return r;
}

export async function readStatus(host, repo) {
  const st = parseStatusZ(check(await git(host, repo, ["status", "--porcelain=v1", "-b", "-z"]), "git status").out);
  const [incoming, outgoing, recent] = await Promise.all([
    st.upstream ? git(host, repo, ["log", "--oneline", "HEAD..@{u}"]) : null,
    st.upstream ? git(host, repo, ["log", "--oneline", "@{u}..HEAD"]) : null,
    git(host, repo, ["log", "--oneline", "-8"]),
  ]);
  return {
    ...st,
    incoming: incoming?.code === 0 ? parseOneline(incoming.out) : [],
    outgoing: outgoing?.code === 0 ? parseOneline(outgoing.out) : [],
    recent: recent.code === 0 ? parseOneline(recent.out) : [],
  };
}

/**
 * Instantánea de solo lectura para la ayuda de Claude: estado, commits de cada lado respecto a origin/main,
 * equivalencias (cherry), reflog y NOMBRES de archivos modificados (nunca su contenido).
 */
export async function collectSnapshot(host, repo, errorText = "") {
  const run = async (args) => {
    const r = await git(host, repo, args, { timeout: 20000 });
    return { ok: r.code === 0, text: (r.code === 0 ? r.out : r.err || r.out || `código ${r.code}`).trim() };
  };
  const [status, branch, local, remote, cherry, reflog, names] = await Promise.all([
    run(["status", "-sb"]),
    run(["branch", "--show-current"]),
    run(["log", "--oneline", "-n", "15", "origin/main..HEAD"]),
    run(["log", "--oneline", "-n", "15", "HEAD..origin/main"]),
    run(["cherry", "-v", "origin/main"]),
    run(["reflog", "-n", "8"]),
    run(["status", "--porcelain=v1"]),
  ]);
  const home = norm(await host.homedir());
  const files = {};
  for (const p of EDITABLE_FILES) {
    const text = await host.readText(join(repo, p)).catch(() => null);
    if (text != null && text.length <= MAX_EDITABLE_TEXT) files[p] = text;
  }
  return {
    files,
    home,
    probes: await probePaths(host, home, errorText),
    status: status.text,
    branch: branch.text,
    local: local.ok ? parseOneline(local.text) : [],
    remote: remote.ok ? parseOneline(remote.text) : [],
    cherry: cherry.ok ? cherry.text : "",
    reflog: reflog.ok ? reflog.text : "",
    dirty: names.ok ? names.text.split(/\r?\n/).filter(Boolean).map((l) => ({ status: l.slice(0, 2).trim() || "?", path: norm(l.slice(3)) })) : [],
  };
}

/** Archivos en conflicto según `git status` (códigos de «unmerged»). Pura. */
export const conflictFiles = (files) => files.filter((f) => /^(DD|AU|UD|UA|DU|AA|UU)$/.test(f.x + f.y));

const MAX_CONFLICT_TEXT = 200000;

/**
 * Conflicto en curso, de solo lectura: tipo (rebase o merge) y, por cada archivo de texto en conflicto,
 * la versión de GitHub y la propia. En un rebase «ours» (etapa 2) es GitHub y «theirs» (etapa 3) es tu commit; en un merge es al revés.
 */
export async function readConflicts(host, repo) {
  const has = (n) => host.exists(`${repo}/.git/${n}`);
  let kind = (await has("rebase-merge")) || (await has("rebase-apply")) ? "rebase" : (await has("MERGE_HEAD")) ? "merge" : null;
  const st = parseStatusZ(check(await git(host, repo, ["status", "--porcelain=v1", "-b", "-z"]), "git status").out);
  const found = conflictFiles(st.files);
  const stage = async (n, path) => {
    const r = await git(host, repo, ["show", `:${n}:${path}`], { timeout: 20000 });
    return r.code === 0 ? r.out.slice(0, MAX_CONFLICT_TEXT).replace(/\r\n/g, "\n") : null;
  };
  const files = [];
  for (const f of found) {
    const text = f.x + f.y === "UU" || f.x + f.y === "AA";
    const [s2, s3] = text ? await Promise.all([stage(2, f.path), stage(3, f.path)]) : [null, null];
    const [remote, local] = kind === "merge" ? [s3, s2] : [s2, s3];
    files.push({ path: f.path, code: f.x + f.y, text, remote, local });
  }
  // Conflictos sin rebase ni merge en curso (p. ej. tras un `stash pop`): «ours» es lo confirmado en el clon y «theirs» lo pendiente.
  if (!kind && files.length) kind = "other";
  return { kind, files };
}

// Carpetas (relativas al home) donde install.ps1 crea enlaces: son las únicas donde se puede quitar un enlace roto.
const LINK_ROOTS = [".claude", ".codex", ".config/opencode", ".config/herdr", "AppData/Roaming/herdr"];

/** Ruta absoluta de un enlace que se puede quitar: dentro del home, en una carpeta de LINK_ROOTS y sin «..». Pura. */
export function linkPathOk(path, home) {
  if (typeof path !== "string" || typeof home !== "string" || !home) return false;
  const p = path.split("\\").join("/").replace(/\/+$/, "");
  const h = home.split("\\").join("/").replace(/\/+$/, "");
  if (/[\0\r\n]/.test(p) || p.split("/").includes("..")) return false;
  const rel = p.toLowerCase().startsWith(`${h.toLowerCase()}/`) ? p.slice(h.length + 1) : null;
  return !!rel && LINK_ROOTS.some((r) => rel.toLowerCase() === r.toLowerCase() || rel.toLowerCase().startsWith(`${r.toLowerCase()}/`));
}

/** Rutas absolutas dentro de las carpetas de enlaces citadas en un texto de error (máx. 3), sin comillas ni caracteres de shell. */
export function pathsInText(text, home) {
  const found = String(text).match(/[A-Za-z]:[\\/][^\s"'<>|*?«»]+/g) || [];
  const out = [];
  for (const raw of found) {
    const p = raw.split(String.fromCharCode(92)).join("/").replace(/[.,;:]+$/, "");
    if (/^[A-Za-z0-9 _.:/()@~-]+$/.test(p) && linkPathOk(p, home) && !out.includes(p)) out.push(p);
  }
  return out.slice(0, 3);
}

/** Solo lectura: atributos reales de las rutas citadas en el error y de su carpeta, para que Claude vea el estado verdadero. */
export async function probePaths(host, home, errorText) {
  const probes = [];
  for (const p of pathsInText(errorText, home)) {
    for (const target of [p, p.slice(0, p.lastIndexOf("/"))]) {
      if (!linkPathOk(target, home) || probes.some((x) => x.path === target)) continue;
      const script = `Get-Item -LiteralPath '${target}' -Force -ErrorAction Stop | Format-List Name,Mode,Attributes,LinkType,Target | Out-String`;
      const r = await host.exec("pwsh", ["-NoProfile", "-Command", script], { timeout: 15000 }).catch((e) => ({ code: 1, err: String(e), out: "" }));
      probes.push({ path: target, text: (r.code === 0 ? r.out : `no accesible: ${(r.err || r.out || "").trim()}`).trim().slice(0, 600) });
    }
  }
  return probes.slice(0, 6);
}

export async function fetchRemote(host, repo) {
  check(await git(host, repo, ["fetch", "--prune"], { timeout: 45000 }), "git fetch");
}

export async function headVersion(host, repo, path) {
  const r = await git(host, repo, ["show", `HEAD:${path}`]);
  return r.code === 0 ? r.out : "";
}

/* Operaciones de escritura para ops.js (op.verb === "run"). */
export const gitOp = (repo, args, label, input) => ({ verb: "run", file: "git", args: ["-c", "core.quotepath=false", ...args], cwd: repo, label, input, timeout: 60000 });
export const pullOp = (repo) => gitOp(repo, ["pull", "--ff-only"], "git pull --ff-only");
// Regla del repositorio: todo se trabaja en main y se publica en main. La app nunca crea ni cambia de rama.
export const WORK_BRANCH = "main";

/** ¿Puede la app guardar o publicar con el clon en esta rama? Pura. */
export function branchPolicy(st) {
  if (!st) return { ok: true, message: "" };
  if (st.branch === WORK_BRANCH) return { ok: true, message: "" };
  const where = st.branch.startsWith("HEAD") ? "en HEAD desacoplado (sin rama)" : `en la rama «${st.branch}»`;
  return {
    ok: false,
    message: `Este repositorio se trabaja solo en ${WORK_BRANCH}, y el clon está ${where}. Guardar y publicar quedan desactivados: vuelve a ${WORK_BRANCH} con «git switch ${WORK_BRANCH}». La app no crea ni cambia de rama.`,
  };
}

// Siempre a origin/main; -u es idempotente y deja main enlazada con su rama remota.
export const pushOp = (repo) => gitOp(repo, ["push", "-u", "origin", WORK_BRANCH], `git push origin ${WORK_BRANCH}`);
/**
 * Rutas que `git add` puede resolver para los archivos de `git status`. Un borrado ya preparado (`D `) y el origen de un
 * renombrado preparado (`R `) no están ni en el índice ni en disco: pasarlos a `git add` falla con «pathspec did not match».
 */
export function stagePaths(files) {
  const out = new Set();
  for (const f of files) {
    if (f.x === "D" && f.y === " ") continue;
    out.add(f.path);
    if (f.orig && f.x !== "R") out.add(f.orig);
  }
  return [...out];
}

/** `git add` solo si hay rutas que añadir; el commit recoge además lo que ya estaba preparado. */
export const commitOps = (repo, paths, message) => [
  ...(paths.length ? [gitOp(repo, ["add", "-A", "--", ...paths], `git add (${paths.length} rutas)`)] : []),
  gitOp(repo, ["commit", "-F", "-"], "git commit", message.endsWith("\n") ? message : `${message}\n`),
];
/**
 * Descartar cambios locales de archivos de `git status`. Lo sin seguimiento y lo añadido van a la papelera (recuperable);
 * lo modificado, borrado o renombrado vuelve al último commit (`checkout HEAD`), y esos cambios no se pueden recuperar.
 * Los archivos en conflicto se omiten: se resuelven eligiendo una versión. Devuelve { ops, lost, trashed, skipped }.
 */
export function discardOps(repo, files) {
  const ops = [];
  const lost = [];
  const trashed = [];
  const skipped = [];
  const run = (args, label) => gitOp(repo, ["--literal-pathspecs", ...args], label);
  const bad = (p) => !p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").includes("..");
  for (const f of files) {
    const code = `${f.x}${f.y}`;
    if (bad(f.path) || (f.orig && bad(f.orig)) || f.label === "en conflicto") { skipped.push(f.path); continue; }
    if (code === "??") { ops.push({ verb: "trash", path: join(repo, f.path), rel: f.path }); trashed.push(f.path); continue; }
    if (f.x === "A" || f.x === "R" || f.x === "C") {
      const paths = f.orig ? [f.orig, f.path] : [f.path];
      ops.push(run(["reset", "-q", "HEAD", "--", ...paths], `git reset ${f.path}`));
      if (f.orig && f.x === "R") { ops.push(run(["checkout", "HEAD", "--", f.orig], `git checkout ${f.orig}`)); lost.push(f.orig); }
      ops.push({ verb: "trash", path: join(repo, f.path), rel: f.path });
      trashed.push(f.path);
      continue;
    }
    ops.push(run(["checkout", "HEAD", "--", f.path], `git checkout HEAD ${f.path}`));
    lost.push(f.path);
  }
  return { ops, lost, trashed, skipped };
}

export const cloneOp = (remote, dest) => ({ verb: "run", file: "git", args: ["clone", remote, dest], label: `git clone ${remote}`, timeout: 300000 });
