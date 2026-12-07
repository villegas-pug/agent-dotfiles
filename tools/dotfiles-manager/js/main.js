// Controlador: estado, acciones y render. Toda escritura pasa por un plan confirmado (ops.js).
import { createDesktopHost } from "./host.js";
import { scanRepo, scanExternals, walk } from "./scan.js";
import { buildModel, missingCreatable } from "./rules.js";
import { doctor, dryRun, explainInstallError, pwshArgs, setSkip, getSkip, appDataSourcesIn, sourceLabel } from "./links.js";
import { readStatus, fetchRemote, headVersion, suggestMessage, pullOp, pushOp, commitOps, cloneOp, branchPolicy, collectSnapshot, readConflicts, discardOps, WORK_BRANCH } from "./git.js";
import { isDiverged, divergedFailure, planFailure, installFailure } from "./rescue.js";
import { buildResolutionPlan, abortOp } from "./conflicts.js";
import { execute } from "./ops.js";
import { checkDeps, explainDepsError } from "./deps.js";
import { readFonts, FONTS_RESTART_NOTE } from "./fonts.js";
import { MCP_FILES, MCP_HARNESS, readMcp, mcpRows } from "./mcp.js";
import { PLUGIN_FILES, PLUGIN_HARNESS, readPlugins, readMarketplaces } from "./plugins.js";
import { scanMods } from "./mods.js";
import { readHooksObject, addHook, removeHook, updateHook } from "./hooks.js";
import { readClPerms } from "./perms.js";
import {
  planSkillSync, planCommandSync, planAgentSync, planEdit, planCreate, planCreateMissing, planAdopt, planInstall, planDeps, planFonts, planMcp,
  planPlugin, planMarketplace, planMod, planHooks, planClPerms, planOcPerm,
} from "./plans.js";
import { join, norm, relTo, plural } from "./util.js";
import { h, icon, timeAgo } from "./ui/dom.js";
import { openSheet, toast, closeSheet, btn, chip } from "./ui/components.js";
import { homeView, listView, linksView, gitView, activityView } from "./ui/views.js";
import { powershellView, powershellPending } from "./ui/powershell.js";
import { mcpView, mcpPending, openMcpForm } from "./ui/mcp.js";
import { pluginsView, pluginsPending, openPluginForm, openMarketForm } from "./ui/plugins.js";
import { modsView, modsAttention } from "./ui/mods.js";
import { hooksView, openHookForm, openRuleForm, openOcPermForm } from "./ui/hooks.js";
import { drawerView } from "./ui/detail.js";
import { adaptBox } from "./ui/adapt.js";
import { openRescue } from "./ui/rescue.js";
import { openConflicts } from "./ui/conflicts.js";
import { installScreen, permissionScreen, onboardScreen } from "./ui/setup.js";

const DEFAULT_REMOTE = "https://github.com/villegas-pug/agent-dotfiles.git";
const ROUTES = ["inicio", "skills", "comandos", "agentes", "mcp", "plugins", "mods", "hooks", "config", "enlaces", "powershell", "git", "actividad"];
const app = document.getElementById("app");
const drawerRoot = document.getElementById("drawer-root");

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
};

const S = {
  host: null, platform: "", home: "", repo: "", route: "inicio",
  scan: null, cfg: {}, doctor: null, doctorError: null, git: null, gitError: null, externals: [], model: null,
  cfgFiles: null, cfgMachine: null, // plugins, mods, hooks y permisos: textos de settings.json, config.toml y opencode.jsonc (repo y equipo) y mods del repo
  mcp: null, mcpMachine: null, mcpShow: false, // MCP del repo y del equipo; mcpShow muestra los valores sin enmascarar
  deps: null, depsError: null, fonts: null, fontsError: null, machineLoaded: false, wtFragment: null, // dependencias y fuentes de la máquina (Windows)
  loading: false, fetching: false, fetchError: null, fetchedAt: 0, scannedAt: 0, error: null,
  filter: {}, query: "", drawer: null, activity: [], actSel: 0,
  page: {}, pageSize: {}, gitTab: null,
  gitSel: new Set(), gitKnown: new Set(), gitMsg: "", gitMsgTouched: false, gitPreview: null,
};

/** Botón «Omitir …» para un bloqueo de AppData, nombrando los destinos que de verdad fallan; null si no hay ninguno conocido. */
function appDataSkip(text) {
  const sources = appDataSourcesIn(text, S.doctor?.rows);
  if (!sources.length) return null;
  return { label: `Omitir ${sources.map(sourceLabel).join(", ")} y seguir enlazando`, run: () => A.skipAppData(sources) };
}

const settle = (p) => p.then((v) => [v, null], (e) => [null, String(e?.message || e)]);

/* ================= datos ================= */
// `recheck`: acción explícita del usuario; al iniciar y al volver a la ventana se omite la reconfirmación lenta de AppData.
async function refresh({ recheck = false } = {}) {
  S.loading = true;
  render();
  try {
    const [[repoData, scanErr], [doc, docErr], [git, gitErr]] = await Promise.all([
      settle(scanRepo(S.host, S.repo)), settle(doctor(S.host, S.repo, { recheck })), settle(readStatus(S.host, S.repo)), loadMcp(), loadCfgFiles(),
    ]);
    if (scanErr) throw new Error(scanErr);
    S.scan = repoData.scan;
    S.cfg = repoData.cfg;
    S.doctor = doc; S.doctorError = docErr;
    S.git = git; S.gitError = gitErr;
    S.externals = await scanExternals(S.host, S.home, new Set([...S.scan.oc.keys(), ...S.scan.cx.keys()])).catch(() => []);
    rebuild();
    S.scannedAt = Date.now();
    S.error = null;
  } catch (e) {
    S.error = `No se pudo leer el clon: ${String(e.message || e)}`;
  } finally {
    S.loading = false;
    render();
  }
  if (S.route === "mcp") loadMcpMachine();
  if (["plugins", "hooks"].includes(S.route)) loadCfgMachine();
  loadMachine(); // sin await: son procesos de pwsh más lentos y no deben retrasar la pantalla
}

/**
 * Dependencias y fuentes de la máquina. Cuesta uno o dos procesos de pwsh (las fuentes, además, vía WMI), así que tras la
 * primera lectura solo se repite al abrir PowerShell o con `force` (después de instalar). Comparte la ejecución en curso.
 */
let machineRun = null;
function loadMachine({ force = false } = {}) {
  if (machineRun) return machineRun;
  if (S.platform !== "win32" || !S.repo || (S.machineLoaded && !force && S.route !== "powershell")) return Promise.resolve();
  machineRun = (async () => {
    const [[deps, dErr], [fonts, fErr]] = await Promise.all([settle(checkDeps(S.host, S.repo)), settle(readFonts(S.host, S.repo))]);
    S.deps = deps; S.depsError = dErr ? explainDepsError(dErr) : null;
    S.fonts = fonts; S.fontsError = fErr ? explainDepsError(fErr) : null;
    S.wtFragment = await S.host.readText(join(S.repo, "powershell/windows-terminal.fragment.json")).catch(() => null);
    S.machineLoaded = true;
    render();
  })().finally(() => { machineRun = null; });
  return machineRun;
}

/** Servidores MCP de los tres archivos del repo (lectura barata: tres archivos de texto). */
async function loadMcp() {
  const texts = {}; const servers = {}; const errors = {};
  for (const k of MCP_HARNESS) {
    texts[k] = await S.host.readText(join(S.repo, MCP_FILES[k])).catch(() => null);
    try { servers[k] = readMcp(k, texts[k]); } catch (e) { servers[k] = new Map(); errors[k] = String(e.message || e); }
  }
  S.mcp = { texts, servers, errors };
}

/** Textos de configuración del repo para Plugins, Mods y Hooks y permisos, y las carpetas de claude/mods (lectura barata). */
async function loadCfgFiles() {
  const texts = {}; const errors = {};
  for (const k of PLUGIN_HARNESS) texts[k] = await S.host.readText(join(S.repo, PLUGIN_FILES[k])).catch(() => null);
  const mods = await scanMods(S.host, S.repo).catch((e) => { errors.mods = String(e.message || e); return []; });
  S.cfgFiles = { texts, mods, errors };
}

/** Los mismos archivos en este equipo (solo lectura), para detectar plugins por importar. */
async function loadCfgMachine() {
  const paths = { cl: ".claude/settings.json", cx: ".codex/config.toml", oc: ".config/opencode/opencode.jsonc" };
  const texts = {};
  for (const k of PLUGIN_HARNESS) texts[k] = await S.host.readText(join(S.home, paths[k])).catch(() => null);
  S.cfgMachine = { texts };
  if (["plugins", "hooks"].includes(S.route)) render();
}

/** MCP que ya existen en este equipo (solo lectura); se pide al abrir el menú MCP y al actualizar. */
async function loadMcpMachine() {
  const paths = { oc: ".config/opencode/opencode.jsonc", cx: ".codex/config.toml", cl: ".claude.json" };
  const servers = {}; const errors = {};
  for (const k of MCP_HARNESS) {
    try { servers[k] = readMcp(k, await S.host.readText(join(S.home, paths[k]))); } catch (e) { servers[k] = new Map(); errors[k] = String(e.message || e); }
  }
  S.mcpMachine = { servers, errors };
  if (S.route === "mcp") render();
}

function rebuild() {
  S.model = buildModel({ scan: S.scan, doctor: S.doctor, git: S.git, cfg: S.cfg, externals: S.externals });
  syncGitSelection();
  const n = S.model.attention.length + (S.git?.behind ? 1 : 0) + S.model.unlinked.length;
  S.host.setBadge(n ? String(n) : "");
}

function syncGitSelection() {
  const files = S.git?.files || [];
  const paths = new Set(files.map((f) => f.path));
  for (const p of [...S.gitSel]) if (!paths.has(p)) S.gitSel.delete(p);
  for (const p of paths) if (!S.gitKnown.has(p)) S.gitSel.add(p);
  S.gitKnown = paths;
  if (!S.gitMsgTouched) S.gitMsg = suggestMessage([...S.gitSel]);
  if (S.gitPreview && !paths.has(S.gitPreview.path)) S.gitPreview = null;
}

async function fetchNow({ quiet = false } = {}) {
  if (S.fetching || !S.repo) return;
  S.fetching = true;
  render();
  const [, err] = await settle(fetchRemote(S.host, S.repo));
  S.fetchError = err;
  if (!err) S.fetchedAt = Date.now();
  const [git, gitErr] = await settle(readStatus(S.host, S.repo));
  S.git = git; S.gitError = gitErr;
  S.fetching = false;
  if (S.model) rebuild();
  render();
  if (err && !quiet) toast("No se pudo contactar con GitHub. Revisa la conexión o las credenciales.", "bad");
}

/* ================= planes y actividad ================= */
function logStart(title) {
  const entry = { time: Date.now(), title, status: "running", steps: [] };
  S.activity.unshift(entry);
  return entry;
}

const previewLoader = (op) => async () => ({ before: (await S.host.readText(op.path)) ?? "", after: op.from ? (await S.host.readText(op.from)) ?? "" : op.text });

function runPlan(plan, opts = {}) {
  const { extra = null, confirmText = null, after = null, success = null, explain = null } = opts;
  // «Adaptar con Claude» modifica el plan y reabre la hoja para que el diff y la confirmación reflejen el cambio.
  const aiBox = adaptBox(plan, () => { closeSheet(); runPlan(plan, opts); });
  openSheet(plan, {
    extra: [extra, aiBox], confirmText,
    onRescue: (error, failed) => A.rescue(planFailure(error, failed)),
    // Windows impide a la app tocar AppData: se ofrece omitir ese destino y seguir con el resto.
    recover: (e) => appDataSkip(e.message),
    loadPreview: (op) => previewLoader(op)(),
    onApply: async () => {
      const entry = logStart(plan.title);
      try {
        const results = await execute(S.host, plan, (op, status, detail) => {
          const label = op.rel || op.label || relTo(S.repo, op.path);
          if (status === "start") entry.steps.push({ label: `${op.verb} ${label}`, status: "running" });
          else {
            const step = entry.steps[entry.steps.length - 1];
            step.status = status;
            if (status === "error") step.detail = String(detail?.message || detail);
          }
        });
        entry.status = "ok";
        await refresh({ recheck: true });
        await after?.(results);
        toast(success || `${plan.title}: hecho.`, "ok", { label: "Ver actividad", run: () => go("actividad") });
      } catch (e) {
        entry.status = "error";
        render();
        if (explain) e.message = explain(String(e.message || e)); // p. ej. alternativa manual cuando falla winget o PSGallery
        throw e;
      }
    },
  });
}

/* ================= acciones ================= */
function go(route) {
  S.route = ROUTES.includes(route) && (route !== "powershell" || S.platform === "win32") ? route : "inicio";
  if (location.hash !== `#${S.route}`) history.replaceState(null, "", `#${S.route}`);
  render();
  if (S.route === "mcp" && S.repo) loadMcpMachine();
  if (["plugins", "hooks"].includes(S.route) && S.repo) loadCfgMachine();
  document.getElementById("content")?.focus({ preventScroll: true });
}

function openDetail(item, extra = {}) {
  S.drawer = { kind: item.kind, name: item.name, tab: "diff", drafts: {}, ...extra };
  renderDrawer();
}

const A = {
  go,
  refresh: () => refresh({ recheck: true }).then(() => fetchNow({ quiet: true })),
  fetch: () => fetchNow(),
  setFilter(kind, v) { S.filter[kind] = v; S.page[`list-${kind}`] = 0; render(); },
  setQuery(v) { S.query = v; for (const k of Object.keys(S.page)) if (k.startsWith("list-")) S.page[k] = 0; renderContent(); },
  setPage(key, p) { S.page[key] = Math.max(0, p); renderContent(); },
  setGitTab(tab) { S.gitTab = tab; renderContent(); },
  selectActivity(i) { S.actSel = i; renderContent(); },
  openDetail,
  closeDetail() { S.drawer = null; renderDrawer(); },
  setDrawer(patch) { Object.assign(S.drawer, patch); renderDrawer(); },
  renderDrawer: () => renderDrawer(),
  readText: (p) => S.host.readText(p),
  openPath: (p) => S.host.openPath(p).catch((e) => toast(String(e.message || e), "bad")),
  showInFolder: (p) => S.host.showInFolder(p).catch((e) => toast(String(e.message || e), "bad")),

  async syncSkill(item, from) {
    // El texto de SKILL.md de origen sirve para avisar de claves que el destino no admite y para validarlo.
    const [skillText] = await settle(S.host.readText(join(item[from].path, "SKILL.md")));
    runPlan(planSkillSync(item, from, S.repo, { skillText: skillText ?? null }));
  },
  syncCommand(item, from, opts = {}) {
    const plan = planCommandSync(item, from, S.repo, opts);
    if (plan.sideEffects && from === "oc" && !opts.disableModelInvocation) plan.notes.push("El comando tiene efectos secundarios (commit, push o borrado): considera marcar «Solo invocación manual» antes de aplicar.");
    runPlan(plan);
  },
  syncAgent(item, from, targets) {
    if (!targets?.length) return toast("Elige al menos un harness de destino.", "bad");
    runPlan(planAgentSync(item, from, targets, S.repo));
  },
  createMissing() {
    const items = missingCreatable(S.model);
    if (!items.length) return toast("No falta nada por crear.", "ok");
    runPlan(planCreateMissing(items, S.repo));
  },
  saveEdit(path, rel, text, original) {
    if (text === original) return toast("No hay cambios que guardar.", "ok");
    runPlan(planEdit(path, rel, text), { success: `${rel} guardado.`, after: () => { if (S.drawer) delete S.drawer.drafts[path]; renderDrawer(); } });
  },
  openCreate(type) {
    const targets = { skill: ["oc", "cx"], command: ["oc", "cl"], agent: ["oc", "cx", "cl"] }[type];
    S.drawer = { kind: "create", form: { type, name: "", description: "", body: "", targets: [...targets] }, drafts: {} };
    renderDrawer();
    setTimeout(() => document.getElementById("f-name")?.focus(), 0);
  },
  create(form) {
    const plan = planCreate(form, S.repo);
    runPlan(plan, {
      success: `${form.name} creado.`,
      after: () => {
        const kind = form.type;
        const item = S.model?.[{ skill: "skills", command: "commands", agent: "agents" }[kind]].find((x) => x.name === form.name);
        if (item) openDetail(item); else A.closeDetail();
        if (kind === "skill" && form.targets.includes("oc")) setTimeout(() => toast("Enlázala para que Claude Code la vea.", "info", { label: "Enlazar", run: A.link }), 400);
      },
    });
  },

  /** Abre «Pedir ayuda a Claude» para un fallo { source, title, error, command? }. */
  async rescue(failure) {
    // Si el bloqueo es un conflicto de archivos, lo que hace falta es elegir una versión, no un diagnóstico.
    if (await A.resolveConflicts({ quiet: true })) return;
    openRescue({
      failure, repo: S.repo, platform: S.platform,
      // Un bloqueo de AppData no tiene arreglo desde la app: se ofrece omitir ese destino y seguir con el resto.
      action: appDataSkip(failure.error),
      collect: () => collectSnapshot(S.host, S.repo, failure.error),
      apply: (plan) => runPlan(plan, { confirmText: `Aplicar ${plural(plan.ops.length, "paso", "pasos")}`, success: "Pasos de Claude aplicados.", after: () => fetchNow({ quiet: true }) }),
    });
  },

  /** Abre la hoja para elegir qué versión conservar en cada archivo en conflicto. Devuelve true si había conflictos. */
  async resolveConflicts({ quiet = false } = {}) {
    let conflict;
    try { conflict = await readConflicts(S.host, S.repo); } catch (e) { if (!quiet) toast(String(e.message || e), "bad"); return false; }
    if (!conflict.files.length) { if (!quiet) toast("No hay conflictos pendientes.", "info"); return false; }
    const { kind } = conflict;
    openConflicts({
      conflict,
      onResolve: (choices) => {
        let plan;
        try { plan = buildResolutionPlan(kind, S.repo, choices); } catch (e) { return toast(String(e.message || e), "bad"); }
        runPlan(plan, { confirmText: "Resolver y continuar", success: "Conflicto resuelto.", after: async () => { await fetchNow({ quiet: true }); setTimeout(() => A.resolveConflicts({ quiet: true }), 400); } });
      },
      onAbort: () => runPlan({ title: kind === "merge" ? "Cancelar la fusión" : "Cancelar el rebase", ops: [abortOp(kind, S.repo)], warnings: [], notes: ["Vuelve al estado anterior a la operación. No se pierde ningún commit."] },
        { confirmText: "Cancelar la operación", success: "Operación cancelada.", after: () => fetchNow({ quiet: true }) }),
    });
    return true;
  },

  /** Marca los destinos de AppData como gestionados desde la terminal y rehace el enlazado con el resto. */
  skipAppData(sources) {
    setSkip([...getSkip(), ...sources]);
    store.set("dfm.skipLinks", JSON.stringify(getSkip()));
    toast(`${sources.map(sourceLabel).join(", ")} se enlazará desde tu terminal (pwsh -File install.ps1); la app lo omite.`, "info");
    A.refresh();
    A.link();
  },
  unskip() {
    setSkip([]);
    store.set("dfm.skipLinks", "[]");
    A.refresh();
  },
  async link() {
    const entry = toastBusy("Simulando install.ps1…");
    try {
      const dry = await dryRun(S.host, S.repo);
      entry.remove();
      const plan = planInstall(S.repo, dry);
      runPlan(plan, { confirmText: dry.lines.length ? `Enlazar ${plural(dry.lines.length, "ruta", "rutas")}` : "Ejecutar install.ps1", success: "Enlaces actualizados." });
    } catch (e) { entry.remove(); installError(e); }
  },
  async unlink() {
    const entry = toastBusy("Simulando la desinstalación…");
    try {
      const dry = await dryRun(S.host, S.repo, { uninstall: true });
      entry.remove();
      runPlan(planInstall(S.repo, dry, { uninstall: true }), { confirmText: "Quitar enlaces", success: "Enlaces quitados." });
    } catch (e) { entry.remove(); installError(e); }
  },
  /**
   * Dependencias y fuentes: cada etapa muestra su vista previa y pide confirmación. `next` encadena la siguiente etapa
   * cuando esta termina bien (se lanza tras cerrarse la hoja actual, que se cierra al volver `after`).
   */
  installDeps(next = null) {
    if (!S.deps) return toast(S.depsError || "Aún se están comprobando las dependencias; inténtalo en unos segundos.", "info");
    const pending = (S.deps?.items || []).filter((d) => d.state !== "ok");
    if (!pending.length) return next ? next() : toast("Las dependencias ya están instaladas.", "info");
    let plan;
    try { plan = planDeps(S.repo, S.deps.items); } catch (e) { return toast(String(e.message || e), "bad"); }
    runPlan(plan, {
      confirmText: `Instalar ${plural(pending.length, "dependencia", "dependencias")}`, success: "Dependencias instaladas.", explain: explainDepsError,
      after: async () => { await loadMachine({ force: true }); if (next) setTimeout(next, 0); },
    });
  },
  installFonts(next = null) {
    if (!S.fonts) return next ? next() : toast(S.fontsError || "Aún se están comprobando las fuentes; inténtalo en unos segundos.", "info");
    if (S.fonts.empty) return next ? next() : toast("Sin fuentes en el repo (powershell/fonts/).", "info");
    const pending = (S.fonts?.items || []).filter((f) => f.state !== "installed");
    if (!pending.length) return next ? next() : toast("Las fuentes ya están instaladas.", "info");
    runPlan(planFonts(S.repo, S.fonts), {
      confirmText: `Instalar ${plural(pending.length, "fuente", "fuentes")}`, success: `Fuentes instaladas. ${FONTS_RESTART_NOTE}`,
      after: async () => { await loadMachine({ force: true }); if (next) setTimeout(next, 0); },
    });
  },
  async copyWt() {
    try { await navigator.clipboard.writeText(S.wtFragment); toast("Fragmento copiado.", "ok"); }
    catch { toast("No se pudo copiar: selecciona el texto del fragmento y cópialo a mano.", "bad"); }
  },
  /* ---- MCP: todo cambio es un plan que se confirma antes de escribir en el repo ---- */
  mcpToggleReveal() { S.mcpShow = !S.mcpShow; renderContent(); },
  mcpForm(name) {
    const row = name ? mcpRows(S.mcp.servers).find((r) => r.name === name) : null;
    const initial = row ? { ...row.ref } : { name: "", type: "stdio", command: "", args: [], env: {}, url: "", headers: {}, enabled: true, extra: null };
    const targets = row ? MCP_HARNESS.filter((k) => row.present[k]) : [...MCP_HARNESS];
    openMcpForm({ initial, targets, isNew: !row, taken: mcpRows(S.mcp.servers).map((r) => r.name) }, (server, to) =>
      runPlan(planMcp({ repo: S.repo, texts: S.mcp.texts, name: server.name, server, targets: to, from: row?.refH ?? null, platform: S.platform }),
        { confirmText: "Guardar en el repo", success: "MCP guardado en el repo. Ejecuta «Enlazar» para llevarlo a este equipo." }));
  },
  mcpCopy(name, from, to) {
    const row = mcpRows(S.mcp.servers).find((r) => r.name === name);
    if (!row) return;
    runPlan(planMcp({ repo: S.repo, texts: S.mcp.texts, name, server: row.ref, targets: to, from, platform: S.platform, title: `Copiar MCP ${name} a ${to.map((k) => ({ oc: "OpenCode", cx: "Codex", cl: "Claude Code" }[k])).join(", ")}` }),
      { confirmText: "Copiar", success: "MCP copiado." });
  },
  mcpToggle(name) {
    const row = mcpRows(S.mcp.servers).find((r) => r.name === name);
    if (!row) return;
    const to = MCP_HARNESS.filter((k) => row.present[k] && k !== "cl");
    if (!to.length) return toast("Claude Code no permite desactivar un MCP a nivel de usuario: elimínalo si no lo quieres.", "info");
    const server = { ...row.ref, enabled: !row.ref.enabled };
    runPlan(planMcp({ repo: S.repo, texts: S.mcp.texts, name, server, targets: to, from: row.refH, platform: S.platform, title: `${server.enabled ? "Activar" : "Desactivar"} MCP ${name}` }),
      { confirmText: server.enabled ? "Activar" : "Desactivar", success: server.enabled ? "MCP activado." : "MCP desactivado." });
  },
  mcpRemove(name) {
    const row = mcpRows(S.mcp.servers).find((r) => r.name === name);
    if (!row) return;
    runPlan(planMcp({ repo: S.repo, texts: S.mcp.texts, name, server: null, targets: MCP_HARNESS.filter((k) => row.present[k]) }),
      { confirmText: "Eliminar", success: "MCP eliminado del repo." });
  },
  mcpAdopt(d) {
    runPlan(planMcp({ repo: S.repo, texts: S.mcp.texts, name: d.name, server: d.server, targets: [d.h], from: d.h, platform: S.platform, title: `Adoptar MCP ${d.name} al repo` }),
      { confirmText: "Adoptar", success: "MCP adoptado. Guárdalo con un commit para llevarlo a tus otros equipos." });
  },
  /* ---- Plugins, Mods, Hooks y permisos: mismo ciclo (plan → confirmar → escribir en el repo) ---- */
  pluginForm(k) { if (!S.cfgFiles) return;
    openPluginForm(k, [...readPlugins(k, S.cfgFiles.texts[k]).keys()], (id, enabled) =>
      runPlan(planPlugin({ repo: S.repo, texts: S.cfgFiles.texts, h: k, id, plugin: { enabled } }), { confirmText: "Guardar en el repo", success: "Plugin guardado en el repo." }));
  },
  pluginToggle(k, id) { if (!S.cfgFiles) return;
    const p = readPlugins(k, S.cfgFiles.texts[k]).get(id);
    if (!p) return;
    runPlan(planPlugin({ repo: S.repo, texts: S.cfgFiles.texts, h: k, id, plugin: { enabled: !p.enabled }, title: `${p.enabled ? "Desactivar" : "Activar"} plugin ${id}` }),
      { confirmText: p.enabled ? "Desactivar" : "Activar", success: p.enabled ? "Plugin desactivado." : "Plugin activado." });
  },
  pluginRemove(k, id) { if (!S.cfgFiles) return; runPlan(planPlugin({ repo: S.repo, texts: S.cfgFiles.texts, h: k, id, plugin: null }), { confirmText: "Quitar", success: "Plugin quitado del repo." }); },
  pluginAdopt(d) { if (!S.cfgFiles) return;
    runPlan(planPlugin({ repo: S.repo, texts: S.cfgFiles.texts, h: d.h, id: d.id, plugin: { enabled: d.plugin.enabled }, title: `Adoptar plugin ${d.id} al repo` }),
      { confirmText: "Adoptar", success: "Plugin adoptado. Guárdalo con un commit para llevarlo a tus otros equipos." });
  },
  marketForm() { if (!S.cfgFiles) return;
    openMarketForm([...readMarketplaces(S.cfgFiles.texts.cl).keys()], (name, repoName) =>
      runPlan(planMarketplace({ repo: S.repo, text: S.cfgFiles.texts.cl, name, repoName }), { confirmText: "Guardar en el repo", success: "Mercado guardado en el repo." }));
  },
  marketRemove(name) { if (!S.cfgFiles) return; runPlan(planMarketplace({ repo: S.repo, text: S.cfgFiles.texts.cl, name, repoName: null }), { confirmText: "Quitar", success: "Mercado quitado del repo." }); },
  modToggle(name, on) { if (!S.cfgFiles) return; runPlan(planMod({ repo: S.repo, text: S.cfgFiles.texts.cl, name, on }), { confirmText: on ? "Activar" : "Desactivar", success: on ? "Mod activado: reinicia Claude Code." : "Mod desactivado: reinicia Claude Code." }); },
  hookForm(row) { if (!S.cfgFiles) return;
    const hooks = readHooksObject(S.cfgFiles.texts.cl);
    openHookForm({ initial: row }, (v) => {
      const next = row ? updateHook(hooks, row, v) : addHook(hooks, v);
      runPlan(planHooks({ repo: S.repo, text: S.cfgFiles.texts.cl, next, title: row ? `Editar hook de ${row.event}` : `Añadir hook a ${v.event}` }),
        { confirmText: "Guardar en el repo", success: "Hook guardado en el repo." });
    });
  },
  hookRemove(row) { if (!S.cfgFiles) return;
    runPlan(planHooks({ repo: S.repo, text: S.cfgFiles.texts.cl, next: removeHook(readHooksObject(S.cfgFiles.texts.cl), row), title: `Quitar hook de ${row.event}` }),
      { confirmText: "Quitar", success: "Hook quitado del repo." });
  },
  permMode(mode) { if (!S.cfgFiles) return;
    const before = readClPerms(S.cfgFiles.texts.cl);
    runPlan(planClPerms({ repo: S.repo, text: S.cfgFiles.texts.cl, after: { ...before, defaultMode: mode }, title: mode ? `Modo de permisos: ${mode}` : "Quitar el modo de permisos por defecto" }),
      { confirmText: "Guardar en el repo", success: "Modo de permisos guardado en el repo." });
    renderContent(); // si se cancela la hoja, el desplegable vuelve al valor del repo
  },
  ruleForm(list) { if (!S.cfgFiles) return;
    const before = readClPerms(S.cfgFiles.texts.cl);
    openRuleForm(list, before, (rule) =>
      runPlan(planClPerms({ repo: S.repo, text: S.cfgFiles.texts.cl, after: { ...before, [list]: [...before[list], rule] }, title: `Añadir regla a ${list}: ${rule}` }),
        { confirmText: "Guardar en el repo", success: "Regla guardada en el repo." }));
  },
  ruleRemove(list, rule) { if (!S.cfgFiles) return;
    const before = readClPerms(S.cfgFiles.texts.cl);
    runPlan(planClPerms({ repo: S.repo, text: S.cfgFiles.texts.cl, after: { ...before, [list]: before[list].filter((r) => r !== rule) }, title: `Quitar regla de ${list}: ${rule}` }),
      { confirmText: "Quitar", success: "Regla quitada del repo." });
  },
  ocPermForm() { if (!S.cfgFiles) return;
    openOcPermForm((entry) => runPlan(planOcPerm({ repo: S.repo, text: S.cfgFiles.texts.oc, entry, title: `Permiso de OpenCode: ${entry.tool}${entry.pattern ? ` ${entry.pattern}` : ""} → ${entry.action}` }),
      { confirmText: "Guardar en el repo", success: "Permiso guardado en el repo." }));
  },
  ocPermSet(e, action) { if (!S.cfgFiles) return;
    runPlan(planOcPerm({ repo: S.repo, text: S.cfgFiles.texts.oc, entry: { tool: e.tool, pattern: e.pattern, action }, title: `Permiso de OpenCode: ${e.tool}${e.pattern ? ` ${e.pattern}` : ""} → ${action}` }),
      { confirmText: "Guardar en el repo", success: "Permiso guardado en el repo." });
    renderContent(); // si se cancela la hoja, el desplegable vuelve al valor del repo
  },
  ocPermRemove(e) { if (!S.cfgFiles) return;
    runPlan(planOcPerm({ repo: S.repo, text: S.cfgFiles.texts.oc, entry: { tool: e.tool, pattern: e.pattern, action: null }, title: `Quitar permiso de OpenCode: ${e.tool}${e.pattern ? ` ${e.pattern}` : ""}` }),
      { confirmText: "Quitar", success: "Permiso quitado del repo." });
  },
  installMissing() { A.installDeps(() => A.installFonts()); },
  /** Dependencias → fuentes → enlaces, con una confirmación por etapa; cancelar una detiene la cadena. */
  setupAll() { A.installDeps(() => A.installFonts(() => A.link())); },
  async adopt(ext) {
    try {
      const files = (await walk(S.host, ext.realPath)).map((f) => f.rel);
      if (!files.length) return toast(`${ext.display} está vacía.`, "bad");
      runPlan(planAdopt(ext, files, S.repo), { success: `${ext.name} adoptada. Guárdala con un commit para llevarla a otros equipos.` });
    } catch (e) { toast(String(e.message || e), "bad"); }
  },

  gitToggle(path, on) { if (on) S.gitSel.add(path); else S.gitSel.delete(path); if (!S.gitMsgTouched) S.gitMsg = suggestMessage([...S.gitSel]); render(); },
  gitSelectAll(on) { S.gitSel = new Set(on ? S.git.files.map((f) => f.path) : []); if (!S.gitMsgTouched) S.gitMsg = suggestMessage([...S.gitSel]); render(); },
  gitMessage(v) { S.gitMsg = v; S.gitMsgTouched = true; },
  async gitShow(f) {
    if (S.gitPreview?.path === f.path) { S.gitPreview = null; return render(); }
    S.gitPreview = { path: f.path, loading: true };
    render();
    const before = f.label === "nuevo" ? "" : await headVersion(S.host, S.repo, f.orig || f.path);
    const after = f.label === "eliminado" ? "" : (await S.host.readText(join(S.repo, f.path))) ?? "";
    S.gitPreview = { path: f.path, before, after };
    render();
  },
  async pull() {
    // Con archivos sin resolver git no puede traer nada: primero hay que elegir qué versión conservar.
    if (await A.resolveConflicts({ quiet: true })) return;
    const g = S.git;
    // Un pull rápido no puede avanzar si ambos lados tienen commits distintos: se explica y se ofrece ayuda.
    if (isDiverged(g)) return A.rescue(divergedFailure(g));
    runPlan({ title: `Traer ${plural(g.behind, "commit", "commits")} de GitHub`, ops: [pullOp(S.repo)], warnings: g.files.length ? ["Tienes cambios sin guardar: si tocan los mismos archivos, git detendrá la operación sin perder nada."] : [], notes: g.incoming.map((c) => `${c.hash} ${c.subject}`) },
      { confirmText: "Traer cambios", success: "Clon actualizado desde GitHub.", after: () => { if (S.model.unlinked.length) toast("Hay elementos nuevos sin enlazar en este equipo.", "info", { label: "Enlazar", run: A.link }); } });
  },
  push() {
    const g = S.git;
    const policy = branchPolicy(g);
    if (!policy.ok) return toast(policy.message, "bad");
    runPlan({ title: `Publicar ${plural(g.ahead, "commit", "commits")} en ${WORK_BRANCH}`, ops: [pushOp(S.repo)], warnings: [], notes: g.outgoing.map((c) => `${c.hash} ${c.subject}`) },
      { confirmText: "Publicar", success: "Cambios publicados en GitHub.", after: () => fetchNow({ quiet: true }) });
  },
  /** Descarta los cambios locales de los archivos indicados (por ruta), con confirmación y casilla. */
  discard(paths) {
    const files = S.git.files.filter((f) => paths.includes(f.path));
    const { ops, lost, trashed, skipped } = discardOps(S.repo, files);
    if (!ops.length) return toast(skipped.length ? "Los archivos en conflicto se resuelven con «Resolver conflictos»." : "No hay nada que descartar.", "info");
    const list = (a) => `${a.slice(0, 6).join(", ")}${a.length > 6 ? ` y ${a.length - 6} más` : ""}`;
    runPlan({
      title: `Descartar cambios de ${plural(ops.length ? files.length - skipped.length : 0, "archivo", "archivos")}`,
      ops,
      critical: true,
      ackText: lost.length ? "Entiendo que estos cambios se pierden y no se pueden recuperar con git." : "Entiendo que estos archivos nuevos irán a la papelera.",
      warnings: [
        ...(lost.length ? [`Vuelven al último commit y se pierden los cambios de: ${list(lost)}. Revisa el diff en la pestaña Git antes de continuar.`] : []),
        ...(skipped.length ? [`Se omiten por estar en conflicto: ${list(skipped)}.`] : []),
      ],
      notes: trashed.length ? [`Van a la papelera y se pueden recuperar desde ella: ${list(trashed)}.`] : [],
    }, { confirmText: "Descartar cambios", success: "Cambios descartados.", after: () => { syncGitSelection(); render(); } });
  },
  commit() {
    const policy = branchPolicy(S.git);
    if (!policy.ok) return toast(policy.message, "bad");
    const files = S.git.files.filter((f) => S.gitSel.has(f.path));
    const paths = [...new Set(files.flatMap((f) => (f.orig ? [f.path, f.orig] : [f.path])))];
    const msg = S.gitMsg.trim();
    runPlan({ title: "Crear commit", ops: commitOps(S.repo, paths, msg), warnings: [], notes: [`Mensaje: ${msg}`, ...files.map((f) => `${f.label}: ${f.path}`)] },
      { confirmText: `Crear commit (${plural(files.length, "archivo", "archivos")})`, success: "Commit creado. Publícalo para llevarlo a tus otros equipos.", after: () => { S.gitMsgTouched = false; S.gitMsg = ""; syncGitSelection(); render(); } });
  },
};

const installError = (e) => toast(String(e.message || e), "bad", { label: "Pedir ayuda a Claude", run: () => A.rescue(installFailure(e.message || e)) });

function toastBusy(text) {
  const el = h("div", { class: "toast info", role: "status" }, h("span", { class: "spinner" }), h("span", null, text));
  document.getElementById("toast-root").append(el);
  return el;
}

/* ================= render ================= */
// Entradas del menú lateral agrupadas en secciones: `{ title }` es un encabezado; el resto es [ruta, texto, icono].
const NAV = [
  ["inicio", "Inicio", "home"],
  { title: "Contenido" }, ["skills", "Skills", "skill"], ["comandos", "Comandos", "command"], ["agentes", "Agentes", "agent"],
  { title: "Integraciones" }, ["mcp", "MCP", "plug"], ["plugins", "Plugins", "skill"], ["mods", "Mods", "box"], ["hooks", "Hooks y permisos", "shield"],
  { title: "Sistema" }, ["config", "Configuración", "config"], ["enlaces", "Enlaces", "link"], ["powershell", "PowerShell", "terminal"], ["git", "Git", "git"], ["actividad", "Actividad", "activity"],
];

function navCount(id) {
  const m = S.model;
  if (!m) return 0;
  return {
    skills: m.counts.skills.pending, comandos: m.counts.commands.pending, agentes: m.counts.agents.pending, config: m.counts.config.pending,
    enlaces: m.unlinked.length, mcp: mcpPending(S), plugins: pluginsPending(S), mods: modsAttention(S), powershell: powershellPending(S), git: (S.git?.behind || 0) + (S.git?.files.length || 0),
  }[id] || 0;
}

function contentView() {
  if (!S.model) {
    return S.error
      ? h("div", { class: "page" }, h("div", { class: "notice bad" }, S.error), btn("Elegir otra carpeta", startOnboarding))
      : h("div", { class: "page" }, h("div", { class: "pipeline skeleton-pipeline" }, [1, 2, 3].map(() => h("div", { class: "stage skeleton-block" }))));
  }
  switch (S.route) {
    case "skills": return listView("skill", S, A);
    case "comandos": return listView("command", S, A);
    case "agentes": return listView("agent", S, A);
    case "mcp": return mcpView(S, A);
    case "plugins": return pluginsView(S, A);
    case "mods": return modsView(S, A);
    case "hooks": return hooksView(S, A);
    case "config": return listView("config", S, A);
    case "enlaces": return linksView(S, A);
    case "powershell": return powershellView(S, A);
    case "git": return gitView(S, A);
    case "actividad": return activityView(S, A);
    default: return homeView(S, A);
  }
}

function renderContent() {
  const content = document.getElementById("content");
  if (!content) return render();
  const searchFocused = document.activeElement?.id === "search";
  const pos = searchFocused ? document.activeElement.selectionStart : null;
  content.replaceChildren(contentView());
  if (searchFocused) {
    const s = document.getElementById("search");
    s?.focus();
    if (pos != null) s?.setSelectionRange(pos, pos);
  }
  scheduleFit();
}

/* Ajusta cada lista paginada a las filas que caben en su alto, sin scroll vertical. */
let fitFrame = 0;
function scheduleFit() {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => fitPagers(0));
}

function fitPagers(depth) {
  let changed = false;
  for (const el of document.querySelectorAll("#content .paged[data-key]")) {
    const body = el.querySelector(".paged-body");
    const rowH = Number(el.dataset.rowh) || 40;
    // Solo se mide cuando el alto lo fija el layout (overflow hidden); si depende del contenido, medirlo
    // haría que el tamaño de página cambie con cada página (p. ej. la última, más corta).
    if (!body || !body.clientHeight || getComputedStyle(body).overflowY !== "hidden") continue;
    const key = el.dataset.key;
    const n = Math.max(1, Math.floor(body.clientHeight / rowH));
    const old = S.pageSize[key];
    if (old !== n) {
      // Conserva el primer elemento visible al cambiar el tamaño de página.
      if (old && S.page[key]) S.page[key] = Math.floor((S.page[key] * old) / n);
      S.pageSize[key] = n;
      changed = true;
    }
  }
  // La barra de páginas puede aparecer o desaparecer al cambiar el tamaño: converge en pocas pasadas.
  if (changed && depth < 3) { renderContent(); cancelAnimationFrame(fitFrame); fitFrame = requestAnimationFrame(() => fitPagers(depth + 1)); }
}

function render() {
  if (!S.repo) return;
  const g = S.git;
  const syncChip = !g ? h("span", { class: "sync-chip bad" }, "git no disponible")
    : g.behind ? h("button", { class: "sync-chip warn", type: "button", onclick: () => go("git") }, icon("down", 13), `${g.behind} por traer`)
      : g.ahead ? h("button", { class: "sync-chip info", type: "button", onclick: () => go("git") }, icon("up", 13), `${g.ahead} por publicar`)
        : h("span", { class: "sync-chip ok" }, icon("check", 13), "al día");

  const sidebar = h("nav", { class: "sidebar", "aria-label": "Secciones" },
    h("div", { class: "brand" }, h("span", { class: "logo", "aria-hidden": "true" }), h("span", null, "Dotfiles Manager")),
    h("ul", null, NAV.filter((e) => e.title || e[0] !== "powershell" || S.platform === "win32").map((e) => {
      if (e.title) return h("li", { class: "nav-title", role: "presentation" }, e.title);
      const [id, label, ic] = e;
      const n = navCount(id);
      return h("li", null, h("a", { href: `#${id}`, class: S.route === id ? "on" : "", "aria-current": S.route === id ? "page" : null },
        icon(ic, 17), h("span", null, label), n ? h("span", { class: "count" }, String(n)) : null));
    })),
    h("div", { class: "sidebar-foot" },
      h("span", { class: "muted small" }, "Clon"),
      h("button", { class: "repo-btn mono", type: "button", title: `${S.repo}\nCambiar carpeta`, onclick: startOnboarding }, S.repo.replace(S.home, "~")),
      S.host.kind === "mock" ? h("span", { class: "demo-badge" }, "Modo demo: datos simulados") : null));

  const topbar = h("header", { class: "topbar" },
    h("div", { class: "crumbs" }, h("span", { class: "mono" }, g?.branch || "—"),
      g && !branchPolicy(g).ok ? chip("warn", `fuera de ${WORK_BRANCH}`) : null, syncChip,
      h("span", { class: "muted small" }, S.loading ? "Leyendo el clon…" : `actualizado ${timeAgo(S.scannedAt)}`)),
    h("span", { class: "grow" }),
    btn("Actualizar", A.refresh, { busy: S.loading || S.fetching, iconName: "refresh", title: "Volver a leer el clon y comprobar GitHub (Ctrl+R)" }));

  app.replaceChildren(h("div", { class: "layout" }, sidebar,
    h("div", { class: "main" }, topbar, h("main", { id: "content", tabindex: "-1" }, contentView()))));
  renderDrawer();
  scheduleFit();
}

function renderDrawer() {
  if (!S.drawer || !S.model && S.drawer.kind !== "create") { drawerRoot.replaceChildren(); return; }
  const scroll = drawerRoot.querySelector(".drawer-body")?.scrollTop || 0;
  drawerRoot.replaceChildren(h("div", { class: "scrim light", onclick: A.closeDetail }), drawerView(S.drawer, S, A));
  const body = drawerRoot.querySelector(".drawer-body");
  if (body) body.scrollTop = scroll;
}

/* ================= arranque ================= */
const O = { step: "choose", mode: "existing", path: "", remote: DEFAULT_REMOTE, dest: "", checks: null, busy: false, error: null, dry: null, platform: "", deps: null, fonts: null, depsError: null };

/** Paso «Dependencias y fuentes» del asistente: lee el estado y lo deja en O para pintarlo. */
async function loadOnboardMachine() {
  const [[deps, dErr], [fonts, fErr]] = await Promise.all([settle(checkDeps(S.host, S.repo)), settle(readFonts(S.host, S.repo))]);
  O.deps = deps; O.fonts = fonts;
  O.depsError = [dErr, fErr].filter(Boolean).map(explainDepsError).join("\n") || null;
  renderOnboard();
}

async function validateRepo(p) {
  if (!p) return "Escribe la ruta del clon.";
  for (const rel of ["install.ps1", "opencode/skills", "codex/skills"]) {
    if (!(await S.host.exists(join(p, rel)))) return `No encuentro ${rel} en ${p}. ¿Es la carpeta correcta?`;
  }
  return null;
}

function enterApp(repo) {
  S.repo = norm(repo).replace(/\/+$/, "");
  store.set("dfm.repo", S.repo);
  go(location.hash.slice(1) || "inicio");
  // Al abrir se lee el clon (la pantalla aparece ya) y después, en segundo plano, solo se consulta GitHub: traer cambios es siempre manual.
  refresh().then(() => fetchNow({ quiet: true }));
}

function renderOnboard() { app.replaceChildren(onboardScreen(O, OA)); }

async function runChecks() {
  const ex = (f, a) => S.host.exec(f, a, { timeout: 20000 });
  const [gitV, pwshV, wingetV] = await Promise.all([
    ex("git", ["--version"]), ex("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"]),
    // winget es un alias de WindowsApps: se consulta a través de pwsh para que resuelva igual que en una terminal.
    S.platform === "win32" ? ex("pwsh", ["-NoProfile", "-Command", "winget --version"]) : Promise.resolve(null),
  ]);
  const major = Number(pwshV.out.trim());
  O.checks = {
    git: { ok: gitV.code === 0, detail: gitV.code === 0 ? gitV.out.trim() : "Instala git y reinicia la app." },
    pwsh: { ok: pwshV.code === 0 && major >= 7, detail: pwshV.code === 0 ? `versión ${major}` : "Instala PowerShell 7." },
  };
  if (S.platform === "win32") {
    O.checks.winget = { ok: wingetV.code === 0, detail: wingetV.code === 0 ? wingetV.out.trim() : "Instala «Instalador de aplicación» (Microsoft Store) o su .msix desde el navegador." };
    const dm = await ex("pwsh", ["-NoProfile", "-Command", "(Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock' -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense"]);
    O.checks.devmode = { ok: dm.out.trim() === "1", detail: dm.out.trim() === "1" ? "activo" : "Actívalo en Configuración > Sistema > Para programadores." };
  }
  renderOnboard();
}

const OA = {
  async useExisting() {
    O.mode = "existing"; O.busy = true; O.error = null; renderOnboard();
    const p = norm(O.path.trim());
    const err = await validateRepo(p);
    O.busy = false;
    if (err) { O.error = err; return renderOnboard(); }
    enterApp(p);
  },
  async clone() {
    O.mode = "clone"; O.error = null;
    const dest = norm(O.dest.trim());
    if (!dest || !O.remote.trim()) { O.error = "Indica el repositorio y la carpeta de destino."; return renderOnboard(); }
    if (await S.host.exists(join(dest, "install.ps1"))) { O.path = dest; return OA.useExisting(); }
    O.busy = true; renderOnboard();
    const entry = logStart(`Clonar ${O.remote}`);
    try {
      await execute(S.host, { ops: [cloneOp(O.remote.trim(), dest)] }, (op, st, d) => { entry.steps.push({ label: op.label, status: st, detail: st === "error" ? String(d?.message || d) : "" }); });
      entry.status = "ok";
      S.repo = dest;
      store.set("dfm.repo", dest);
      O.busy = false;
      if (S.platform === "win32") {
        O.step = "deps"; O.deps = null; O.fonts = null; O.depsError = null; renderOnboard();
        await loadOnboardMachine();
      } else await OA.toLink();
    } catch (e) {
      entry.status = "error";
      O.error = /already exists|ya existe/i.test(e.message) ? `La carpeta ${dest} ya existe y no está vacía. Elige otra o usa «Ya tengo un clon».` : explainInstallError(e.message);
      O.busy = false;
    }
    renderOnboard();
  },
  /** Pasa al paso de enlaces y simula install.ps1. */
  async toLink() {
    O.step = "link"; O.busy = false; O.error = null; O.dry = null; renderOnboard();
    try { O.dry = await dryRun(S.host, S.repo); } catch (e) { O.error = explainInstallError(e.message); }
    renderOnboard();
  },
  /** Instala todo lo pendiente de dependencias y fuentes; el botón de la pantalla, que lista lo que se hará, es la confirmación. */
  async installMachine() {
    O.busy = true; O.error = null; renderOnboard();
    const entry = logStart("Dependencias y fuentes");
    try {
      const ops = [];
      if (O.deps?.items.some((d) => d.state !== "ok")) ops.push(...planDeps(S.repo, O.deps.items).ops);
      if (O.fonts?.items?.some((f) => f.state !== "installed")) ops.push(...planFonts(S.repo, O.fonts).ops);
      await execute(S.host, { ops }, (op, st, d) => { entry.steps.push({ label: op.label || op.rel, status: st, detail: st === "error" ? String(d?.message || d) : "" }); });
      entry.status = "ok";
      await OA.toLink();
    } catch (e) {
      entry.status = "error";
      O.error = explainDepsError(String(e.message || e));
      O.busy = false;
      renderOnboard();
    }
  },
  async install() {
    O.busy = true; O.error = null; renderOnboard();
    const entry = logStart("Enlazar este equipo");
    try {
      await execute(S.host, { ops: [{ verb: "run", file: "pwsh", args: pwshArgs(S.repo), cwd: S.repo, label: "install.ps1", timeout: 120000 }] }, (op, st, d) => { entry.steps.push({ label: op.label, status: st, detail: st === "error" ? String(d?.message || d) : "" }); });
      entry.status = "ok";
      OA.finish();
    } catch (e) {
      entry.status = "error";
      O.error = explainInstallError(e.message);
      O.busy = false;
      renderOnboard();
    }
  },
  finish() { O.busy = false; enterApp(S.repo); },
};

async function startOnboarding(message = null) {
  S.drawer = null;
  renderDrawer();
  closeSheet();
  O.step = "choose"; O.busy = false; O.error = typeof message === "string" ? message : null; O.platform = S.platform;
  O.path = S.repo || store.get("dfm.repo") || (S.platform === "win32" ? "F:/work-space/agent-dotfiles" : `${S.home}/work-space/agent-dotfiles`);
  O.dest = O.dest || `${S.home}/work-space/agent-dotfiles`;
  S.repo = "";
  renderOnboard();
  runChecks().catch(() => {});
}

function drawIcon() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "#17201d";
  g.beginPath();
  if (g.roundRect) g.roundRect(8, 8, 240, 240, 56); else g.rect(8, 8, 240, 240);
  g.fill();
  g.strokeStyle = "#e9eeeb";
  g.lineWidth = 10;
  g.lineCap = "round";
  g.beginPath(); g.moveTo(128, 72); g.lineTo(70, 176); g.lineTo(186, 176); g.closePath(); g.stroke();
  for (const [x, y, col] of [[128, 72, "#14a394"], [70, 176, "#7c5cf0"], [186, 176, "#e06a4a"]]) {
    g.fillStyle = col; g.beginPath(); g.arc(x, y, 28, 0, Math.PI * 2); g.fill();
  }
  return c.toDataURL("image/png");
}

async function startWithHost(host) {
  S.host = host;
  S.platform = host.platform;
  host.setIcon(drawIcon());
  const perm = await host.permission();
  if (perm !== "granted") {
    app.replaceChildren(permissionScreen(perm, async () => {
      try { if (perm === "denied") await host.managePermissions(); else await host.requestPermission(); } catch { /* el estado se vuelve a leer */ }
      startWithHost(host);
    }));
    return;
  }
  S.home = norm(await host.homedir());
  const saved = store.get("dfm.repo") || host.defaultRepo;
  if (saved && !(await validateRepo(saved))) return enterApp(saved);
  if (!saved && S.platform === "win32" && !(await validateRepo("F:/work-space/agent-dotfiles"))) return enterApp("F:/work-space/agent-dotfiles");
  startOnboarding(saved ? `El clon guardado (${saved}) ya no es válido en este equipo.` : null);
}

try { setSkip(JSON.parse(store.get("dfm.skipLinks") || "[]")); } catch { setSkip([]); }
window.addEventListener("hashchange", () => { if (S.repo) go(location.hash.slice(1)); });
window.addEventListener("resize", () => { if (S.repo && S.model) scheduleFit(); });
document.addEventListener("keydown", (e) => {
  if (!S.repo) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") { e.preventDefault(); A.refresh(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (!["skills", "comandos", "agentes", "config"].includes(S.route)) go("skills");
    document.getElementById("search")?.focus();
  } else if (e.key === "Escape" && S.drawer && !document.querySelector("#sheet-root .sheet")) A.closeDetail();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && S.repo && !S.loading && Date.now() - S.scannedAt > 60000) refresh();
});

/* Arranque: escritorio real, demo en localhost o invitación a instalar. */
const desktop = typeof claude === "undefined" ? null : await claude.use("desktop");
if (desktop?.fs) {
  startWithHost(createDesktopHost(desktop, await desktop.os.platform()));
} else if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  const { createMockHost } = await import("./host-mock.js");
  startWithHost(createMockHost());
} else {
  const state = await desktop?.install?.state().catch(() => "unavailable");
  app.replaceChildren(installScreen(state, async () => {
    const open = state === "installed" && desktop.install.open;
    await (open ? desktop.install.open() : desktop.install.request()).catch(() => {});
  }));
}
