// Host en memoria para el modo demo (solo localhost, sin API de escritorio).
// Reproduce el estado real del clon para iterar la UI; nunca toca el disco.
import { join, norm, dirname } from "./util.js";

const HOME = "C:/Users/demo";
const REPO = "F:/work-space/agent-dotfiles";

const SKILLS = {
  dotfiles: "Instala, audita o revierte los enlaces de dotfiles mediante install.ps1.",
  "find-skills": "Descubre e instala skills para agentes a partir de una necesidad.",
  "frontend-backend-db-map": "Mapea campos de un formulario frontend hasta backend y base de datos.",
  "git-push-cloud": "Publica commits con verificaciones y confirmación explícita.",
  "harness-sync": "Migra artefactos entre OpenCode, Claude Code y Codex dentro de un proyecto.",
  "hybrid-email-format": "Genera correos profesionales con formato híbrido HTML.",
  "jupyter-notebook": "Crea y edita notebooks Jupyter con plantillas.",
  "kill-session-processes": "Termina procesos que escuchan puertos de desarrollo, con confirmación.",
  "obsidian-markdown": "Markdown con sintaxis de Obsidian: wikilinks, callouts y properties.",
  "playwright-cli": "Automatiza el navegador y trabaja con tests de Playwright.",
  "prompt-augmenter": "Enriquece una solicitud con augmenters elegidos por el usuario.",
  "session-rename": "Propone nombres de sesión en formato feature-action.",
  "sync-agents": "Compara y alinea skills, agentes y comandos entre los tres harness.",
};

const skillMd = (name, desc, extra = "") =>
  `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\n## Cuándo usarla\n\n${desc}\n\n## Pasos\n\n1. Lee el contexto del usuario.\n2. Propón el plan antes de actuar.\n3. Pide confirmación para cualquier escritura.\n${extra}`;

function fixture() {
  const files = new Map();
  const put = (p, t) => files.set(norm(p), t);
  for (const [name, desc] of Object.entries(SKILLS)) {
    put(`${REPO}/opencode/skills/${name}/SKILL.md`, skillMd(name, desc));
    put(`${REPO}/codex/skills/${name}/SKILL.md`, skillMd(name, desc));
  }
  put(`${REPO}/codex/skills/prompt-augmenter/SKILL.md`, skillMd("prompt-augmenter", SKILLS["prompt-augmenter"], "\n## Selector\n\n- Omitir\n- Todos\n- Personalizar (hasta tres preguntas por pantalla)\n"));
  put(`${REPO}/opencode/skills/session-rename/SKILL.md`, skillMd("session-rename", SKILLS["session-rename"], "\n## Formato\n\nUsa `{{feature}}-{{action}}` en inglés y kebab-case.\n"));
  for (const h of ["opencode", "codex"]) {
    put(`${REPO}/${h}/skills/jupyter-notebook/references/experiments.md`, "# Experimentos\n\nPlantilla de experimento.\n");
    put(`${REPO}/${h}/skills/obsidian-markdown/references/CALLOUTS.md`, "# Callouts\n\n> [!note]\n> Ejemplo.\n");
  }
  put(`${REPO}/codex/skills/hybrid-email-format/agents/openai.yaml`, "interface:\n  display_name: Hybrid email\n");
  const wrap = (skill) => `---\ndescription: Atajo para la skill ${skill}\nagent: build\n---\n\nUsa la skill \`${skill}\` con $ARGUMENTS.\n`;
  for (const [cmd, skill] of [["dotfiles", "dotfiles"], ["harness-sync", "harness-sync"], ["prompt-augmenter", "prompt-augmenter"], ["sync-agents", "sync-agents"], ["push-cloud", "git-push-cloud"], ["kill-servers", "kill-session-processes"], ["session-rename", "session-rename"]]) {
    put(`${REPO}/opencode/commands/${cmd}.md`, wrap(skill));
  }
  const commitBody = "\nEstado actual:\n\n!`git status --short`\n\nDiff:\n\n!`git diff --stat`\n\nPropón un mensaje Conventional Commits en español para: $ARGUMENTS\n";
  put(`${REPO}/opencode/commands/commit.md`, `---\ndescription: Propone y crea un commit\nagent: build\n---\n${commitBody}`);
  put(`${REPO}/claude/commands/commit.md`, `---\ndescription: Propone y crea un commit\nargument-hint: "[contexto]"\nallowed-tools: "Bash(git status:*), Bash(git diff:*)"\ndisable-model-invocation: true\n---\n${commitBody}`);
  const pw = "\nAbre Chrome en modo headed con playwright-cli y ejecuta: $ARGUMENTS\n";
  put(`${REPO}/opencode/commands/playwright-headed.md`, `---\ndescription: Abre Chrome headed con playwright-cli\n---\n${pw}`);
  put(`${REPO}/claude/commands/playwright-headed.md`, `---\ndescription: Abre Chrome headed con playwright-cli\nargument-hint: "<prompt>"\n---\n${pw}`);
  for (const d of ["opencode/agents", "codex/agents", "claude/agents"]) put(`${REPO}/${d}/.gitkeep`, "");
  put(`${REPO}/AGENTS.md`, "# Global Agent Rules\n");
  put(`${REPO}/install.ps1`, "# install.ps1\n");
  put(`${REPO}/powershell/windows-terminal.fragment.json`, JSON.stringify({ profiles: { defaults: { cursorShape: "filledBox", font: { face: "MesloLGS NF", weight: "semi-bold" } }, list: [{ guid: "{574e775e-4f2a-5b96-ac1e-a2962a402336}", name: "PowerShell", source: "Windows.Terminal.PowershellCore", font: { face: "FiraCode Nerd Font Mono" } }] } }, null, 2));
  put(`${REPO}/powershell/modules.json`, JSON.stringify([{ name: "posh-git", version: "1.1.0" }, { name: "Terminal-Icons", version: "0.11.0" }, { name: "z", version: "1.1.14" }], null, 2));
  for (const f of ["FiraCode/FiraCodeNerdFont-Regular.ttf", "FiraCode/FiraCodeNerdFont-Bold.ttf", "Meslo/MesloLGS NF Regular.ttf"]) put(`${REPO}/powershell/fonts/${f}`, "demo-font");
  const clSettings = (extraPlugins = "") => `{\n  "env": {\n    "CLAUDE_CODE_PLUGIN_DIRS": "~/.claude/mods/gitflow"\n  },\n  "model": "haiku",\n  "hooks": {\n    "SessionStart": [\n      { "matcher": "^(startup|resume)$", "hooks": [ { "type": "command", "command": "powershell -NoProfile -File $HOME/.claude/hooks/herdr-agent-state.ps1 session", "timeout": 10 } ] }\n    ]\n  },\n  "enabledPlugins": {\n    "postman@claude-plugins-official": true${extraPlugins}\n  },\n  "extraKnownMarketplaces": {\n    "claude-code-mods": { "source": { "source": "github", "repo": "hamzafer/claude-code-mods" } }\n  },\n  "permissions": {\n    "allow": ["Read", "Bash(git status:*)"],\n    "deny": ["Bash(rm -rf *)"]\n  },\n  "skipDangerousModePermissionPrompt": true\n}\n`;
  put(`${REPO}/claude/settings.json`, clSettings());
  put(`${HOME}/.claude/settings.json`, clSettings(',\n    "otro-plugin@mercado-local": true'));
  for (const [mod, desc] of [["gitflow", "Asistente Git en la terminal"], ["agent-control-center", "Supervisa agentes de Herdr"]]) {
    put(`${REPO}/claude/mods/${mod}/.claude-plugin/plugin.json`, JSON.stringify({ name: mod, version: "0.1.0", description: desc }, null, 2));
    put(`${REPO}/claude/mods/${mod}/hooks/hooks.json`, '{ "modules": ["./register.tsx"] }');
  }
  // MCP de demo: el repo y este equipo (el equipo tiene uno más y una versión distinta).
  const ocMcp = '{\n   "mcp": {\n      // servidor de documentación\n      "context7": { "type": "remote", "url": "https://mcp.context7.com/mcp", "headers": { "CONTEXT7_API_KEY": "{env:CONTEXT7_API_KEY}" }, "enabled": false },\n      "chrome-devtools": { "type": "local", "command": ["npx", "-y", "chrome-devtools-mcp@latest"], "enabled": true }\n   }\n}\n';
  const cxMcp = '[features]\nhooks = true\n\n[mcp_servers.chrome-devtools]\ncommand = "npx"\nargs = ["-y", "chrome-devtools-mcp@latest"]\n\n[mcp_servers.powerbi-modeling-mcp]\ncommand = "npx"\nargs = ["-y", "@microsoft/powerbi-modeling-mcp@latest", "--start", "--readwrite"]\nstartup_timeout_sec = 120\n';
  const ocCfg = ocMcp.replace(/\n\}\n$/, ',\n   "plugin": ["@tarquinen/opencode-dcp@latest"],\n   "permission": { "skill": { "*": "allow", "git-push-cloud": "ask" } }\n}\n');
  const cxCfg = `approvals_reviewer = "user"\n\n${cxMcp}\n[plugins."claude-mem@thedotmack"]\nenabled = true\n\n[plugins."browser@openai-bundled"]\nenabled = true\n\n[windows]\nsandbox = "elevated"\n`;
  put(`${REPO}/opencode/opencode.jsonc`, ocCfg);
  put(`${REPO}/codex/config.toml`, cxCfg);
  put(`${REPO}/claude/claude.json`, '{\n  "mcpServers": {\n    "chrome-devtools": { "type": "stdio", "command": "npx", "args": ["-y", "chrome-devtools-mcp@latest"] }\n  }\n}\n');
  put(`${HOME}/.config/opencode/opencode.jsonc`, ocCfg);
  put(`${HOME}/.codex/config.toml`, `${cxCfg}\n[mcp_servers.node_repl]\ncommand = "node"\nargs = ["repl.js"]\n`);
  put(`${HOME}/.claude.json`, '{\n  "mcpServers": {\n    "playwright": { "type": "stdio", "command": "npx", "args": ["@playwright/mcp@latest"] }\n  }\n}\n');
  put(`${REPO}/tools/dotfiles-manager/dotfiles-manager.json`, JSON.stringify({ intentionalDivergences: ["skill:prompt-augmenter"] }));
  put(`${HOME}/.agents/skills/herdr/SKILL.md`, skillMd("herdr", "Controla Herdr, un multiplexor de terminal para agentes."));
  put(`${HOME}/.claude/skills/synced/state.json`, "{}");
  return files;
}

const CONFIG_LINKS = [
  ["AGENTS.md", ".codex/AGENTS.md"], ["AGENTS.md", ".config/opencode/AGENTS.md"], ["AGENTS.md", ".claude/CLAUDE.md"],
  ["codex/agents", ".codex/agents"], ["codex/skills", ".codex/skills"], ["opencode/agents", ".config/opencode/agents"],
  ["opencode/commands", ".config/opencode/commands"], ["opencode/themes", ".config/opencode/themes"],
  ["claude/agents", ".claude/agents"], ["claude/commands", ".claude/commands"], ["claude/statusline.js", ".claude/statusline.js"],
  ["claude/mods/gitflow", ".claude/mods/gitflow"], ["claude/mods/agent-control-center", ".claude/mods/agent-control-center"],
  ["claude/settings.json", ".claude/settings.json"], ["opencode/opencode.jsonc", ".config/opencode/opencode.jsonc"],
  ["opencode/dcp.jsonc", ".config/opencode/dcp.jsonc"], ["herdr/config.toml", "AppData/Roaming/herdr/config.toml"], ["powershell/Microsoft.PowerShell_profile.ps1", "Documents/PowerShell/Microsoft.PowerShell_profile.ps1"], ["powershell/themes/jandedobbeleer.omp.json", "AppData/Local/oh-my-posh/themes/jandedobbeleer.omp.json"],
];

export function createMockHost() {
  const files = fixture();
  const head = new Map(files);
  const links = new Map([[`${HOME}/.claude/skills/herdr`, `${HOME}/.agents/skills/herdr`]]);
  const linked = new Set(Object.keys(SKILLS));
  // Con ?diverge en la URL el demo simula un clon con historial divergente (para probar la ayuda de Claude).
  const diverge = /[?&]diverge\b/.test(globalThis.location?.search || "");
  const git = { behind: diverge ? 3 : 2, ahead: diverge ? 2 : 0, dirty: new Map([["claude/settings.json", " M"]]) };
  const incoming = ["9c1e2f0 feat(skills): agrega frontend-backend-db-map a Codex", "7b3a911 docs: aclara el flujo de install.ps1"];
  const recent = ["af6f841 chore(dotfiles): añade configuración portable de herdr", "851bc41 docs(skills): make notebook helper path portable", "b3fadec feat(skills): agregar frontend-backend-db-map a OpenCode"];

  const resolve = (p) => {
    const n = norm(p);
    for (const [link, target] of links) if (n === link || n.startsWith(`${link}/`)) return target + n.slice(link.length);
    return n;
  };
  const touch = (p) => {
    const n = norm(p);
    if (n.startsWith(`${REPO}/`)) {
      const rel = n.slice(REPO.length + 1);
      git.dirty.set(rel, head.has(n) ? (files.has(n) ? " M" : " D") : "??");
      if (head.has(n) && files.get(n) === head.get(n)) git.dirty.delete(rel);
    }
  };
  const isDir = (p) => { const n = `${resolve(p)}/`; for (const k of files.keys()) if (k.startsWith(n)) return true; return false; };
  const delay = (ms = 60) => new Promise((r) => setTimeout(r, ms));

  const doctorOut = () => {
    const out = [];
    for (const [src, tgt] of CONFIG_LINKS) {
      out.push(src === "herdr/config.toml" || src === "claude/mods/agent-control-center" || src.startsWith("powershell/themes/") ? `WARN ${HOME}/${tgt} (missing; origen esperado: ${src})` : `OK ${HOME}/${tgt} -> ${src}`);
    }
    for (const k of files.keys()) {
      const m = k.match(new RegExp(`^${REPO}/opencode/skills/([^/]+)/SKILL\\.md$`));
      if (!m) continue;
      out.push(linked.has(m[1]) ? `OK ${HOME}/.claude/skills/${m[1]} -> opencode/skills/${m[1]}` : `WARN ${HOME}/.claude/skills/${m[1]} (missing; origen esperado: opencode/skills/${m[1]})`);
    }
    return out.join("\n");
  };

  // Dependencias y fuentes simuladas: un módulo ausente, uno con otra versión y una fuente ya instalada, para ver todos los estados.
  const machine = {
    omp: [],
    modules: { "posh-git": ["1.1.0"], "Terminal-Icons": ["0.10.0"], z: [] },
    fonts: new Map([["Meslo/MesloLGS NF Regular.ttf", true]]),
  };
  const fontsReport = () => JSON.stringify([...files.keys()].filter((k) => k.startsWith(`${REPO}/powershell/fonts/`)).sort().map((k) => {
    const rel = k.slice(`${REPO}/powershell/fonts/`.length);
    const on = machine.fonts.get(rel);
    return { rel, family: rel.startsWith("Meslo") ? "MesloLGS NF" : "FiraCode Nerd Font Mono", regName: `${rel} (TrueType)`, hash: "aa", destHash: on ? "aa" : null, registered: !!on };
  }));

  return {
    kind: "mock",
    platform: "win32",
    homedir: async () => HOME,
    defaultRepo: REPO,
    async readText(p) { await delay(5); const v = files.get(resolve(p)); return v == null ? null : String(v); },
    async readBytes(p) { const v = files.get(resolve(p)); if (v == null) throw new Error(`ENOENT: ${p}`); return new TextEncoder().encode(v); },
    async writeText(p, t) { await delay(); files.set(resolve(p), t); touch(p); },
    async list(p) {
      const base = `${resolve(p)}/`;
      const seen = new Map();
      for (const k of files.keys()) {
        if (!k.startsWith(base)) continue;
        const rest = k.slice(base.length);
        const name = rest.split("/")[0];
        if (!seen.has(name)) seen.set(name, { name, isFile: !rest.includes("/"), isDirectory: rest.includes("/"), isSymbolicLink: false });
      }
      for (const link of links.keys()) {
        if (dirname(link) === norm(p)) seen.set(link.split("/").pop(), { name: link.split("/").pop(), isFile: false, isDirectory: false, isSymbolicLink: true });
      }
      return [...seen.values()];
    },
    async exists(p) { const r = resolve(p); return files.has(r) || isDir(r); },
    async lstat(p) { return { isSymbolicLink: links.has(norm(p)) }; },
    async realpath(p) { return resolve(p); },
    async mkdirp() {},
    async copyFile(from, to) { await delay(); files.set(resolve(to), files.get(resolve(from))); touch(to); },
    async trash(p) {
      await delay();
      const r = resolve(p);
      for (const k of [...files.keys()]) if (k === r || k.startsWith(`${r}/`)) { files.delete(k); touch(k); }
    },
    async unlink(p) { links.delete(norm(p)); },
    async removeLink(p) { links.delete(norm(p)); },
    async openPath() {},
    async showInFolder() {},
    async exec(file, args = [], opts = {}) {
      await delay(400);
      const a = args.filter((x) => !["-c", "core.quotepath=false", "core.editor=true"].includes(x));
      const ok = (out = "") => ({ out, err: "", code: 0 });
      if (file === "pwsh") {
        if (a.includes("-Doctor")) return ok(doctorOut());
        if (a.includes("-DryRun")) {
          const lines = doctorOut().split("\n").filter((l) => l.startsWith("WARN")).map((l) => l.replace(/^WARN (.+?) \((\w+);.*$/, "would-link $1 ($2; reemplazo sin respaldo)"));
          return ok(lines.join("\n"));
        }
        const cmd = a[a.indexOf("-Command") + 1] || "";
        if (a.includes("-Command") && cmd.includes("Get-Module")) return ok(JSON.stringify({ modules: machine.modules, omp: machine.omp }));
        if (a.includes("-Command") && cmd.startsWith("winget install")) { await delay(600); machine.omp = ["24.0.0"]; return ok(); }
        if (a.includes("-Command") && cmd === "winget --version") return ok("v1.9.25200\n");
        const mod = cmd.match(/^Install-Module (\S+) -RequiredVersion (\S+)/);
        if (mod) { await delay(600); machine.modules[mod[1]] = [mod[2]]; return ok(); }
        if (a.includes("-Mode")) {
          const mode = a[a.indexOf("-Mode") + 1];
          if (mode === "check") return ok(fontsReport());
          await delay(800);
          for (const k of files.keys()) if (k.startsWith(`${REPO}/powershell/fonts/`)) machine.fonts.set(k.slice(`${REPO}/powershell/fonts/`.length), true);
          return ok("installed");
        }
        if (a.includes("-Command")) return ok("7\n");
        for (const k of files.keys()) { const m = k.match(new RegExp(`^${REPO}/opencode/skills/([^/]+)/`)); if (m) linked.add(m[1]); }
        return ok("linked ok");
      }
      if (file === "git") {
        const cmd = a[0];
        if (cmd === "status") {
          const info = [git.ahead && `ahead ${git.ahead}`, git.behind && `behind ${git.behind}`].filter(Boolean).join(", ");
          const headLine = `## main...origin/main${info ? ` [${info}]` : ""}`;
          if (!a.includes("-z")) return ok([...(a.includes("-sb") ? [headLine] : []), ...[...git.dirty].map(([p, c]) => `${c} ${p}`)].join("\n"));
          return ok([headLine, ...[...git.dirty].map(([p, c]) => `${c} ${p}`)].join("\0") + "\0");
        }
        if (cmd === "log") {
          if (a.includes("HEAD..@{u}") || a.includes("HEAD..origin/main")) return ok(incoming.slice(0, git.behind).join("\n"));
          if (a.includes("@{u}..HEAD") || a.includes("origin/main..HEAD")) return ok(recent.slice(0, git.ahead).join("\n"));
          return ok(recent.join("\n"));
        }
        if (cmd === "branch" && a[1] === "--show-current") return ok("main\n");
        if (cmd === "cherry") return ok(recent.slice(0, git.ahead).map((l, i) => `${i ? "+" : "-"} ${l}`).join("\n"));
        if (cmd === "reflog") return ok(recent.slice(0, 3).map((l, i) => `${l.split(" ")[0]} HEAD@{${i}}: commit: ${l.split(" ").slice(1).join(" ")}`).join("\n"));
        if (cmd === "rebase") { git.behind = 0; return ok("Successfully rebased and updated refs/heads/main."); }
        if (cmd === "reset") { git.behind = 0; git.ahead = 0; git.dirty.clear(); return ok("HEAD is now at 9769dfb"); }
        if (cmd === "merge" || cmd === "switch" || cmd === "stash") return ok("");
        if (cmd === "show") return ok(head.get(`${REPO}/${a[1].replace(/^HEAD:/, "")}`) ?? "");
        if (cmd === "fetch") return ok("");
        if (cmd === "pull") {
          if (git.ahead && git.behind) return { out: "", err: "hint: Diverging branches can't be fast-forwarded, you need to either:\nhint:\nhint:   git merge --no-ff\nhint:\nhint: or:\nhint:\nhint:   git rebase\nfatal: Not possible to fast-forward, aborting.", code: 128 };
          git.behind = 0;
          return ok("Fast-forward");
        }
        if (cmd === "add") return ok("");
        if (cmd === "commit") {
          recent.unshift(`${Math.random().toString(16).slice(2, 9)} ${String(opts.input || "").split("\n")[0]}`);
          for (const p of git.dirty.keys()) head.set(`${REPO}/${p}`, files.get(`${REPO}/${p}`));
          git.dirty.clear();
          git.ahead++;
          return ok("");
        }
        if (cmd === "push") { git.ahead = 0; return ok(""); }
        if (cmd === "clone") return ok("");
        if (cmd === "--version") return ok("git version 2.47.1");
      }
      return { out: "", err: `demo: comando no simulado ${file} ${a.join(" ")}`, code: 1 };
    },
    setBadge: async () => true,
    setIcon: async () => null,
    permission: async () => "granted",
    requestPermission: async () => ({ "full-access": "granted" }),
    managePermissions: async () => {},
  };
}

export const MOCK_REPO = REPO;
export const mockPath = (...p) => join(REPO, ...p);
