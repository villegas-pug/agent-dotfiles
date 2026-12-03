// Inventario del clon y del equipo a través del host (real o demo).
import { join, sha256Hex, textHash } from "./util.js";
import { parseFrontmatter } from "./convert.js";

const SKIP_DIR = /^(\.|node_modules$|__pycache__$)/;
const SKILL_IGNORE = /^agents\/openai\.yaml$|(^|\/)\.skill-lock\.json$/;
const TEXT_EXT = /\.(md|json|jsonc|toml|ya?ml|js|ps1|py|txt|svg|ipynb)$/i;

export async function walk(host, dir, rel = "") {
  const out = [];
  for (const e of await host.list(dir)) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory) { if (!SKIP_DIR.test(e.name)) out.push(...(await walk(host, join(dir, e.name), r))); }
    else if (e.isFile) out.push({ rel: r, path: join(dir, e.name) });
  }
  return out;
}

async function fileHash(host, path) {
  let bytes = await host.readBytes(path);
  if (TEXT_EXT.test(path)) bytes = new TextEncoder().encode(new TextDecoder().decode(bytes).replace(/\r\n/g, "\n"));
  return sha256Hex(bytes);
}

async function scanSkills(host, root) {
  const map = new Map();
  for (const e of await host.list(root)) {
    if (!e.isDirectory || SKIP_DIR.test(e.name)) continue;
    const dir = join(root, e.name);
    const files = (await walk(host, dir)).filter((f) => !SKILL_IGNORE.test(f.rel));
    const entries = await Promise.all(files.map(async (f) => [f.rel, await fileHash(host, f.path)]));
    entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const digest = await textHash(entries.map(([r, x]) => `${r}\0${x}`).join("\n"));
    const skillMd = await host.readText(join(dir, "SKILL.md"));
    const description = skillMd ? parseFrontmatter(skillMd).meta.description || "" : "";
    map.set(e.name, { path: dir, files: new Map(entries), digest, description });
  }
  return map;
}

async function scanFiles(host, dir, ext) {
  const map = new Map();
  for (const e of await host.list(dir)) {
    if (!e.isFile || !e.name.endsWith(ext)) continue;
    const path = join(dir, e.name);
    const text = (await host.readText(path)) ?? "";
    let meta;
    let body;
    if (ext === ".md") ({ meta, body } = parseFrontmatter(text));
    else {
      const get = (k) => (text.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m")) || [])[1] || "";
      meta = { name: get("name"), description: get("description") };
      body = text;
    }
    map.set(e.name.slice(0, -ext.length), { path, text, meta, body, bodyHash: await textHash(body.trim()) });
  }
  return map;
}

export async function scanRepo(host, repo) {
  const [oc, cx, ocCmd, clCmd, ocAg, cxAg, clAg, cfgText] = await Promise.all([
    scanSkills(host, join(repo, "opencode/skills")),
    scanSkills(host, join(repo, "codex/skills")),
    scanFiles(host, join(repo, "opencode/commands"), ".md"),
    scanFiles(host, join(repo, "claude/commands"), ".md"),
    scanFiles(host, join(repo, "opencode/agents"), ".md"),
    scanFiles(host, join(repo, "codex/agents"), ".toml"),
    scanFiles(host, join(repo, "claude/agents"), ".md"),
    host.readText(join(repo, "tools/dotfiles-manager/dotfiles-manager.json")),
  ]);
  let cfg = {};
  try { cfg = cfgText ? JSON.parse(cfgText) : {}; } catch { cfg = {}; }
  return { scan: { oc, cx, ocCmd, clCmd, ocAg, cxAg, clAg }, cfg };
}

/** Skills presentes en los directorios de los harness que el clon no gestiona. */
export async function scanExternals(host, home, repoSkillNames) {
  const out = [];
  for (const dir of [".claude/skills", ".config/opencode/skills"]) {
    for (const e of await host.list(join(home, dir))) {
      if (e.name.startsWith(".") || repoSkillNames.has(e.name)) continue;
      const path = join(home, dir, e.name);
      const hasSkill = await host.exists(join(path, "SKILL.md"));
      let realPath = path;
      if (e.isSymbolicLink) { try { realPath = await host.realpath(path); } catch { realPath = path; } }
      out.push({ name: e.name, path, display: `~/${dir}/${e.name}`, isLink: !!e.isSymbolicLink, realPath, hasSkill });
    }
  }
  return out;
}
