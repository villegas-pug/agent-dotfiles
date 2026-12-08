#!/usr/bin/env node
// Status line HUD con marco (╭╮╰╯). Requiere una Nerd Font en el terminal.
//   título  powerline: @usuario  proyecto  subdir  rama ±n, host, repo…   PR #n
//   fila 1  modelo · medidor de esfuerzo ◆ costo ◆ líneas ◆ duración
//   fila 2  ctx barra % sobre la ventana total ◆ ▓░░░░ "203k/1M"
//   fila 2b cmp barra % hasta la auto-compactación ◆ ▓▓▓░░ "203k/399k" (solo si hay auto-compact)
//   fila 3  5h  barra % restante ◆ ▓▓░░░ tiempo transcurrido ↻ reinicio (color por uso), proyección de agotamiento
//   fila 4  7d  barra % restante ◆ ▓▓░░░ tiempo transcurrido ↻ reinicio (color por uso), proyección de agotamiento
//   fila 5  spend limit (solo con gateway)
//   fila 6  pc  barra % aciertos del prompt cache ◆ expira ◆ fallos ◆ recarga ◆ llamadas (solo iconos + cifras)
//   pie     sesión (o "sesión nueva") | thinking | style | versión | reloj
// ctx/5h/7d/usd comparten rejilla: etiqueta de 3 celdas y barra de 10, así barras y % alinean.
// Política: nunca se trunca texto; se descartan partes de menor prioridad y el
// marco crece para alojar lo imprescindible (p. ej. un nombre de sesión largo).
// El color del marco refleja la gravedad. Con menos de MIN_FRAME_COLUMNS
// columnas degrada a líneas sin marco.
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');

const ESC = '\x1b';
const RESET = `${ESC}[0m`;
const paint = (code, text) => `${ESC}[${code}m${text}${RESET}`;
const DAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

// Todos los iconos (Nerd Font) en un solo lugar: si alguno no rinde bien, se cambia aquí.
const GLYPHS = {
  user: '💻', // 💻 usuario en su PC
  project: '\u{1f4c2}', // 📂 (emojis del título: más grandes que los glifos Nerd Font)
  sub: '\u{1f4c1}', // 📁
  powerCap: '', // flecha sólida que cierra el título
  branch: '',
  ahead: '',
  behind: '',
  worktree: '\u{1f333}', // 🌳
  agent: '\u{1f916}', // 🤖
  vim: '',
  host: '🖥️', // 🖥️ host (distinto del 💻 de usuario; VS16 no suma ancho)
  dirs: '',
  pr: '',
  model: '\u{1f9e0}', // emoji cerebro: más grande que el glifo MDI; ocupa 2 celdas (WIDE_RE)
  fast: '',
  cost: '',
  lines: '',
  duration: '',
  api: '',
  ctx: '',
  compact: '\uf066', // fila cmp (nf-fa-compress)
  cache: '',
  ttl: '',
  five: '',
  seven: '',
  reset: '',
  spend: '',
  think: '',
  session: '📌', // 📌 sesión con nombre
  style: '',
  version: '',
  clock: '',
  warn: '',
  barFull: '━',
  // Mismo glifo que el tramo lleno: así todas las barras miden lo mismo y alinean en columna.
  barEmpty: '━',
  requests: '',
  sessionWorktree: '\u{1f333}', // 🌳
  recache: '',
  burn: '',
  repo: '\u{1f4e6}', // 📦
  sessionNew: '🌱', // 🌱 sesión aún sin nombre
};

// Esfuerzo: medidor de texto de 5 segmentos (se ve al tamaño de las letras, a diferencia
// de un glifo Nerd Font); los segmentos llenos y el color suben con el nivel.
const fg = (n) => `38;5;${n}`;
const EFFORT_SEGMENTS = 5;
const EFFORTS = {
  low: { filled: 1, color: fg(244) },
  medium: { filled: 2, color: fg(75) },
  high: { filled: 3, color: fg(141) },
  xhigh: { filled: 4, color: fg(177) },
  max: { filled: 5, color: fg(213) },
};

// Paleta "neón accesible" (apta para daltonismo): sin depender de verde/rojo.
const COLORS = {
  ok: fg(45),
  warn: fg(214),
  crit: `1;${fg(203)}`,
  accent: fg(45),
  branch: fg(177),
  model: `1;${fg(255)}`,
  money: fg(220),
  added: fg(75),
  removed: fg(208),
  cache: fg(80),
  session: fg(159),
  pr: fg(177),
  muted: fg(245),
  empty: fg(240),
};
const STATE_COLORS = [COLORS.ok, COLORS.warn, COLORS.crit];

// Paleta del título powerline (truecolor). `bg` es el fondo común de los segmentos.
const rgb = (hex, layer = 38) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `${layer};2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
};
const TITLE = {
  user: rgb('#BB9AF7'),
  dir: rgb('#71939C'), // subdirectorio y datos secundarios
  project: rgb('#7DE2D1'),
  branch: rgb('#A9B1D6'),
  dirty: rgb('#E0AF68'),
};
// Fondo de cada segmento: su color mezclado al 16% sobre una base oscura.
const BASE_BG = [0x1a, 0x1b, 0x26];
const tint = (hex) => {
  const n = Number.parseInt(hex.slice(1), 16);
  const mix = (c, i) => Math.round(BASE_BG[i] + (c - BASE_BG[i]) * 0.16);
  const h = (v) => v.toString(16).padStart(2, '0');
  return `#${h(mix((n >> 16) & 255, 0))}${h(mix((n >> 8) & 255, 1))}${h(mix(n & 255, 2))}`;
};
const TITLE_BG = {
  user: tint('#BB9AF7'),
  project: tint('#7DE2D1'),
  branch: tint('#A9B1D6'),
  dir: tint('#71939C'),
};

// Separador entre grupos: rombo tenue (no se confunde con los bordes verticales
// del marco) rodeada de espacio doble.
const SEP = `  ${paint(COLORS.empty, '◆')}  `;

// Marco: ancho interior entre MIN_INNER y MAX_INNER; por debajo, sin marco.
const MIN_INNER = 44;
const MAX_INNER = 76;
const DEFAULT_COLUMNS = 80;
const FRAME_PADDING = 4; // "│ " + " │"
const MIN_FRAME_COLUMNS = MIN_INNER + FRAME_PADDING;

// Burn rate: solo con al menos 5 minutos de sesión para que la cifra sea estable.
const BURN_RATE_MIN_MS = 5 * 60000;

// Proyección de agotamiento de límites: umbrales mínimos para no alarmar con pocos datos.
const FIVE_HOUR_MS = 5 * 3600000;
const SEVEN_DAY_MS = 7 * 24 * 3600000;
const PROJECTION_MIN_ELAPSED_MS = 10 * 60000;
const PROJECTION_MIN_USED = 5;

// Aviso de re-cache cuando al cache le queda menos de este tiempo.
const RECACHE_WARN_MS = 60000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const pct3 = (n) => `${String(n).padStart(3)}%`;

// Icono con color seguido de un espacio (evita solapes con fuentes no-Mono).
const ic = (glyph, color) => `${paint(color, glyph)} `;

// Ancho visible en celdas: sin ANSI ni OSC 8, y con emojis anchos como 2.
const ANSI_RE = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b\x07]*(?:\x07|\x1b\\)/g;
const WIDE_RE = /[☔☕⚡✅❌\u{1f300}-\u{1faff}]/u;
// Emojis compuestos: el ZWJ une el siguiente carácter al anterior (0 celdas) y VS16 no ocupa.
const ZWJ = '‍';
const VS16 = '️';
const cellWidth = (s) => {
  let width = 0;
  let joined = false;
  for (const ch of s.replace(ANSI_RE, '')) {
    if (ch === ZWJ) {
      joined = true;
    } else if (joined) {
      joined = false;
    } else if (ch !== VS16) {
      width += WIDE_RE.test(ch) ? 2 : 1;
    }
  }
  return width;
};

// Enlace clicable (OSC 8); los terminales sin soporte lo ignoran.
const hyperlink = (url, text) => `${ESC}]8;;${url}${ESC}\\${text}${ESC}]8;;${ESC}\\`;

// Estados 0 sano, 1 aviso, 2 crítico. El contexto se mide por uso; los límites, por lo restante.
const ctxState = (used) => (used < 50 ? 0 : used < 80 ? 1 : 2);
const leftState = (left) => (left >= 40 ? 0 : left >= 15 ? 1 : 2);
const stateFlag = (state) => (state === 2 ? ` ${paint(COLORS.crit, GLYPHS.warn)}` : '');

// Etiqueta de la rejilla ctx/5h/7d/usd con ancho fijo para que barras y % alineen en columna.
const GRID_LABEL_CELLS = 3;
const gridLabel = (text) => paint(COLORS.muted, text.padEnd(GRID_LABEL_CELLS));

// Barra fina (glifo, no fondo) para que las filas contiguas no se fundan en un bloque.
const BAR_CELLS = 10;
const bar = (pct, colorAt) => {
  const filled = Math.round((pct / 100) * BAR_CELLS);
  let out = '';
  for (let i = 0; i < filled; i += 1) out += paint(colorAt(i), GLYPHS.barFull);
  if (filled < BAR_CELLS) out += paint(COLORS.empty, GLYPHS.barEmpty.repeat(BAR_CELLS - filled));
  return out;
};
// Contexto: degradado por zonas según la posición de cada celda.
const contextBar = (used) => bar(used, (i) => STATE_COLORS[ctxState(((i + 0.5) * 100) / BAR_CELLS)]);
// Límites: color sólido del estado.
const solidBar = (pct, color) => bar(pct, () => color);

// Medidor de progreso de texto (tamaño de letra): ▓ avance, ░ resto. `fraction` en 0..1.
const SHADE_SEGMENTS = 5;
const shadeMeter = (fraction, color) => {
  const filled = Math.round(clamp(fraction, 0, 1) * SHADE_SEGMENTS);
  return `${paint(color, '▓'.repeat(filled))}${paint(COLORS.empty, '░'.repeat(SHADE_SEGMENTS - filled))}`;
};

// 1000000 -> "1M", 200000 -> "200k".
const formatSize = (n) => {
  if (n === null || n <= 0) return null;
  if (n >= 1e6) return `${Number((n / 1e6).toFixed(1))}M`;
  return `${Math.round(n / 1e3)}k`;
};

// 4320000 -> "1h12m", 95000 -> "1m", 12000 -> "12s".
const formatDuration = (ms) => {
  const totalMin = Math.floor(ms / 60000);
  if (totalMin >= 60) return `${Math.floor(totalMin / 60)}h${pad(totalMin % 60)}m`;
  if (totalMin >= 1) return `${totalMin}m`;
  return `${Math.max(0, Math.floor(ms / 1000))}s`;
};

// Tiempo restante hasta una fecha futura; null si ya pasó.
const formatCountdown = (date) => {
  const ms = date.getTime() - Date.now();
  if (ms <= 0) return null;
  const totalMin = Math.ceil(ms / 60000);
  if (totalMin >= 60) return `${Math.floor(totalMin / 60)}h${pad(totalMin % 60)}m`;
  return `${totalMin}m`;
};

const toDate = (epoch) => {
  const n = num(epoch);
  if (n === null) return null;
  // Segundos Unix; tolera milisegundos.
  const d = new Date(n < 1e12 ? n * 1000 : n);
  return Number.isNaN(d.getTime()) ? null : d;
};

const normalizePath = (s) => s.replace(/\\/g, '/').replace(/\/+$/, '');

// "~" en lugar del home; separadores normalizados a "/".
const shortenHome = (p) => {
  const target = normalizePath(p);
  const homes = [process.env.USERPROFILE, process.env.HOME, os.homedir()].filter(Boolean).map(normalizePath);
  for (const home of homes) {
    if (target.toLowerCase() === home.toLowerCase()) return '~';
    if (target.toLowerCase().startsWith(`${home.toLowerCase()}/`)) return `~${target.slice(home.length)}`;
  }
  return target;
};

// Subdirectorio de `cwd` respecto al proyecto; null si es el mismo o queda fuera.
const relativeSubdir = (cwd, proj) => {
  const c = normalizePath(cwd);
  const p = normalizePath(proj);
  if (c.toLowerCase() === p.toLowerCase()) return null;
  return c.toLowerCase().startsWith(`${p.toLowerCase()}/`) ? c.slice(p.length + 1) : null;
};

// Rama, archivos sucios y adelanto/atraso respecto al remoto. La rama se lee de .git/HEAD
// (sin procesos). El estado de git se cachea y se actualiza en segundo plano: el render
// nunca espera a git, que en Windows puede tardar más de medio segundo.
const GIT_CACHE_TTL_MS = 5000;
const GIT_STATUS_TIMEOUT_MS = 10000;
const GIT_REFRESH_LOCK_MS = 10000;

// Carpeta .git del repositorio que contiene `cwd`; en worktrees .git es un archivo "gitdir: ...".
const gitDirOf = (cwd) => {
  let dir = normalizePath(cwd);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    try {
      if (fs.statSync(dotGit).isDirectory()) return dotGit;
      const match = fs.readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)$/m);
      return match ? path.resolve(dir, match[1].trim()) : null;
    } catch {
      // Sin .git en esta carpeta: se sube a la madre.
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
};

// Rama actual desde .git/HEAD; "detached" si HEAD apunta directamente a un commit.
const readBranch = (cwd) => {
  const gitDir = gitDirOf(cwd);
  if (!gitDir) return null;
  try {
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = head.match(/^ref: refs\/heads\/(.+)$/);
    return ref ? ref[1] : 'detached';
  } catch {
    return null;
  }
};

const gitCacheFile = (cwd) =>
  path.join(os.tmpdir(), `claude-statusline-git-${crypto.createHash('md5').update(cwd).digest('hex')}.json`);
const readGitCache = (cwd) => {
  try {
    return JSON.parse(fs.readFileSync(gitCacheFile(cwd), 'utf8'));
  } catch {
    return null;
  }
};
const writeGitCache = (cwd, entry) => {
  try {
    fs.writeFileSync(gitCacheFile(cwd), JSON.stringify(entry));
  } catch {
    // Caché opcional.
  }
};

// Consulta git y guarda sucios, adelanto y atraso. Se ejecuta en el proceso en segundo plano.
const refreshGit = (cwd) => {
  let out;
  try {
    out = execFileSync('git', ['-C', cwd, '--no-optional-locks', 'status', '--porcelain=v1', '-b'], {
      encoding: 'utf8',
      timeout: GIT_STATUS_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
  } catch {
    // Sin repositorio, git ausente o timeout: se conserva la caché anterior.
    return;
  }
  const [header = '', ...files] = out.split('\n').filter(Boolean);
  const ahead = Number(header.match(/ahead (\d+)/)?.[1] || 0);
  const behind = Number(header.match(/behind (\d+)/)?.[1] || 0);
  writeGitCache(cwd, { at: Date.now(), started: 0, status: { dirty: files.length, ahead, behind } });
};

// Devuelve la rama y el último estado en caché (aunque esté vencido). Si la caché venció y no hay
// una consulta en curso, lanza otra en un proceso desacoplado: el render no espera a git.
const gitInfo = (cwd) => {
  if (!cwd) return null;
  const branch = readBranch(cwd);
  if (!branch) return null;
  const cache = readGitCache(cwd);
  const now = Date.now();
  const stale = !cache || now - cache.at >= GIT_CACHE_TTL_MS;
  const inProgress = now - (cache?.started || 0) < GIT_REFRESH_LOCK_MS;
  if (stale && !inProgress) {
    writeGitCache(cwd, { at: cache?.at || 0, started: now, status: cache?.status ?? null });
    spawn(process.execPath, [__filename, '--refresh-git', cwd], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  }
  const status = cache?.status;
  return { branch, dirty: status?.dirty ?? 0, ahead: status?.ahead ?? 0, behind: status?.behind ?? 0 };
};

// Descarta partes de mayor prioridad (menor = se conserva primero) hasta que `widthOf`
// quepa en `max` celdas. Nunca trunca texto.
const selectParts = (parts, max, widthOf) => {
  const kept = parts.slice();
  while (max > 0 && kept.length > 1 && widthOf(kept) > max) {
    const worst = Math.max(...kept.map((p) => p.priority));
    if (worst <= 1) break;
    kept.splice(kept.map((p) => p.priority).lastIndexOf(worst), 1);
  }
  return kept;
};

// Une partes con un separador; null si no queda ninguna.
const fitParts = (parts, sep, max) => {
  const kept = selectParts(parts, max, (k) => cellWidth(k.map((p) => p.text).join(sep)));
  return kept.length ? kept.map((p) => p.text).join(sep) : null;
};

// Ancho de lo imprescindible (prioridad 1) de una fila: el marco debe poder alojarlo.
const minWidth = (parts, sep) =>
  cellWidth(
    parts
      .filter((p) => p.priority <= 1)
      .map((p) => p.text)
      .join(sep),
  );

// Porcentaje de contexto usado (0-100) o null.
const ctxUsedPct = (data) => {
  const used = num(data?.context_window?.used_percentage);
  const remaining = num(data?.context_window?.remaining_percentage);
  const value = used !== null ? used : remaining !== null ? 100 - remaining : null;
  return value === null ? null : clamp(Math.round(value), 0, 100);
};

// Porcentaje restante (0-100) de una ventana de límite o null.
const limitLeft = (limit) => {
  const used = num(limit?.used_percentage);
  return used === null ? null : clamp(Math.round(100 - used), 0, 100);
};

// Conteo de tokens compacto: 340 -> "340", 12400 -> "12k", 1200000 -> "1.2M".
const formatTokens = (n) => (n === null || n < 0 ? null : n < 1000 ? String(Math.round(n)) : formatSize(n));

// Tokens en contexto y el límite sobre el que se mide el %, para que ambos usen el mismo
// denominador. `used_percentage` se mide sobre la ventana de auto-compact (Claude Code
// ≥ 2.1.336), así que límite = en uso / (uso% / 100). `auto` es false si el límite coincide
// con la ventana completa (auto-compact desactivado).
const AUTO_COMPACT_TOLERANCE = 0.02;
const contextBudget = (data) => {
  const used = num(data?.context_window?.total_input_tokens);
  const pct = num(data?.context_window?.used_percentage);
  if (used === null || used <= 0 || pct === null || pct <= 0) return null;
  const limit = Math.round(used / (pct / 100));
  const size = num(data?.context_window?.context_window_size);
  const auto = !(size !== null && size > 0 && Math.abs(limit - size) / size <= AUTO_COMPACT_TOLERANCE);
  return { used: formatTokens(used), limit: formatTokens(limit), auto };
};

// Uso sobre la ventana total del modelo (como Codex/OpenCode): { pct, used, size } o null.
const contextTotal = (data) => {
  const used = num(data?.context_window?.total_input_tokens);
  const size = num(data?.context_window?.context_window_size);
  if (used === null || used < 0 || size === null || size <= 0) return null;
  return { pct: clamp(Math.round((used / size) * 100), 0, 100), used: formatTokens(used), size: formatTokens(size) };
};

// Medidor de esfuerzo "▰▰▰▱▱ high"; nivel desconocido: solo el texto.
const effortMeter = (level) => {
  const style = EFFORTS[level];
  if (!style) return paint(COLORS.muted, level);
  const filled = paint(style.color, '▰'.repeat(style.filled));
  const empty = paint(COLORS.empty, '▱'.repeat(EFFORT_SEGMENTS - style.filled));
  return `${filled}${empty} ${paint(style.color, level)}`;
};

// Tiempo hasta agotar un límite al ritmo lineal actual; null si no se agotaría antes del reinicio
// o si aún hay pocos datos (poca ventana transcurrida o poco uso).
const projectExhaustion = (limit, windowMs) => {
  const used = num(limit?.used_percentage);
  const reset = toDate(limit?.resets_at);
  if (used === null || reset === null || used < PROJECTION_MIN_USED || used >= 100) return null;
  const now = Date.now();
  const elapsed = windowMs - (reset.getTime() - now);
  if (elapsed < PROJECTION_MIN_ELAPSED_MS) return null;
  const msToEmpty = ((100 - used) * elapsed) / used;
  if (now + msToEmpty >= reset.getTime()) return null;
  return formatDuration(msToEmpty);
};

// Título (borde superior): usuario ➜ proyecto, git, host y estado de sesión.
// `shortProject`: muestra solo el nombre de la carpeta del proyecto (si la ruta completa no cabe).
const buildTitleParts = (data, shortProject = false) => {
  const user = (os.userInfo().username || process.env.USERNAME || '').split('\\').pop();
  const cwd = str(data?.workspace?.current_dir) || str(data?.cwd);
  const proj = str(data?.workspace?.project_dir) || cwd || '';
  const projLabel = shortProject ? normalizePath(proj).split('/').pop() : shortenHome(proj);
  const parts = [
    { priority: 1, bg: TITLE_BG.user, text: `${ic(GLYPHS.user, TITLE.user)}${paint(TITLE.user, `@${user}`)}` },
    { priority: 1, bg: TITLE_BG.project, text: `${ic(GLYPHS.project, TITLE.project)}${paint(TITLE.project, projLabel)}` },
  ];
  const add = (priority, text, bg = TITLE_BG.dir) => text && parts.push({ priority, text, bg });

  const sub = cwd && proj ? relativeSubdir(cwd, proj) : null;
  if (sub) add(3, `${ic(GLYPHS.sub, TITLE.dir)}${paint(TITLE.dir, sub)}`);

  const git = gitInfo(cwd);
  if (git) {
    const dirty = git.dirty > 0 ? ` ${paint(TITLE.dirty, `±${git.dirty}`)}` : '';
    const ahead = git.ahead > 0 ? ` ${paint(COLORS.ok, `${GLYPHS.ahead}${git.ahead}`)}` : '';
    const behind = git.behind > 0 ? ` ${paint(COLORS.warn, `${GLYPHS.behind}${git.behind}`)}` : '';
    add(2, `${ic(GLYPHS.branch, TITLE.branch)}${paint(TITLE.branch, git.branch)}${dirty}${ahead}${behind}`, TITLE_BG.branch);
  }

  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) {
    add(3, `${ic(GLYPHS.host, TITLE.dir)}${paint(TITLE.dir, os.hostname())}`);
  }
  // Worktree de sesión (--worktree) con su rama de origen; si no, el worktree de git.
  const sessionWorktree = str(data?.worktree?.name);
  const worktree = str(data?.workspace?.git_worktree);
  if (sessionWorktree) {
    const origin = str(data.worktree.original_branch);
    const originText = origin ? ` ← ${origin}` : '';
    add(4, `${ic(GLYPHS.sessionWorktree, TITLE.dir)}${paint(TITLE.dir, `wt:${sessionWorktree}${originText}`)}`);
  } else if (worktree) {
    add(4, `${ic(GLYPHS.worktree, TITLE.dir)}${paint(TITLE.dir, `wt:${worktree}`)}`);
  }
  const agent = str(data?.agent?.name);
  if (agent) add(4, `${ic(GLYPHS.agent, TITLE.dir)}${paint(TITLE.dir, `agent:${agent}`)}`);
  const vim = str(data?.vim?.mode);
  if (vim) add(4, `${ic(GLYPHS.vim, TITLE.dir)}${paint(TITLE.dir, vim.toLowerCase())}`);
  const extraDirs = Array.isArray(data?.workspace?.added_dirs) ? data.workspace.added_dirs.length : 0;
  if (extraDirs > 0) add(5, `${ic(GLYPHS.dirs, TITLE.dir)}${paint(TITLE.dir, `+${extraDirs} dirs`)}`);

  // Repositorio remoto (origin) como enlace clicable.
  const repo = data?.workspace?.repo;
  const owner = str(repo?.owner);
  const name = str(repo?.name);
  if (owner && name) {
    const host = str(repo.host);
    const label = `${owner}/${name}`;
    const text = host ? hyperlink(`https://${host}/${label}`, label) : label;
    add(5, `${ic(GLYPHS.repo, TITLE.dir)}${paint(TITLE.dir, text)}`);
  }

  return parts;
};

// Título powerline: cada segmento con su fondo y una flecha sólida que enlaza con el siguiente
// (la última, sobre el fondo por defecto). `paint` termina con RESET (borraría el fondo), así
// que se reaplica tras cada uno. Cada segmento suma 3 celdas: espacio inicial, final y flecha.
const POWER_CELLS = 3;
const powerWidth = (parts) => parts.reduce((sum, p) => sum + cellWidth(p.text) + POWER_CELLS, 0);
const powerline = (parts, max) => {
  const kept = selectParts(parts, max, powerWidth);
  return kept
    .map((p, i) => {
      const bg = `${ESC}[${rgb(p.bg, 48)}m`;
      const next = kept[i + 1];
      const arrow = `${ESC}[${rgb(p.bg)};${next ? rgb(next.bg, 48) : '49'}m${GLYPHS.powerCap}${RESET}`;
      return `${bg} ${p.text.replaceAll(RESET, `${RESET}${bg}`)} ${RESET}${arrow}`;
    })
    .join('');
};

// Insignia del PR/MR abierto (borde superior derecho).
const PR_STATES = {
  approved: [COLORS.ok, '✓'],
  pending: [COLORS.warn, '…'],
  changes_requested: [COLORS.crit, '✗'],
  draft: [COLORS.muted, '◌'],
};
const buildPullRequest = (data) => {
  const n = num(data?.pr?.number);
  if (n === null) return null;
  const label = `${data.pr.kind === 'mr' ? 'MR' : 'PR'} #${n}`;
  const url = str(data.pr.url);
  const [color, icon] = PR_STATES[data.pr.review_state] || [null, null];
  const badge = `${ic(GLYPHS.pr, COLORS.pr)}${paint(COLORS.pr, url ? hyperlink(url, label) : label)}`;
  return icon ? `${badge} ${paint(color, icon)}` : badge;
};

// Fila 1: modelo · esfuerzo | costo | líneas | duración.
const buildModelParts = (data) => {
  const parts = [];
  const add = (priority, text) => text && parts.push({ priority, text });

  const model = str(data?.model?.display_name);
  if (model) {
    const effort = str(data?.effort?.level);
    const effortText = effort ? `  ${effortMeter(effort)}` : '';
    const fast = data?.fast_mode === true ? ` ${paint(COLORS.money, GLYPHS.fast)}` : '';
    add(1, `${ic(GLYPHS.model, COLORS.accent)}${paint(COLORS.model, model)}${effortText}${fast}`);
  }

  const cost = num(data?.cost?.total_cost_usd);
  const duration = num(data?.cost?.total_duration_ms);
  if (cost !== null) {
    const rate = cost > 0 && duration !== null && duration >= BURN_RATE_MIN_MS ? cost / (duration / 3600000) : null;
    const rateText = rate !== null ? ` ${paint(COLORS.muted, `~$${rate.toFixed(2)}/h`)}` : '';
    add(2, `${ic(GLYPHS.cost, COLORS.money)}${paint(COLORS.money, `$${cost.toFixed(2)}`)}${rateText}`);
  }

  const added = num(data?.cost?.total_lines_added) || 0;
  const removed = num(data?.cost?.total_lines_removed) || 0;
  if (added || removed) {
    add(3, `${ic(GLYPHS.lines, COLORS.muted)}${paint(COLORS.added, `+${added}`)} ${paint(COLORS.removed, `−${removed}`)}`);
  }

  if (duration !== null) {
    const api = num(data?.cost?.total_api_duration_ms);
    const apiText = api ? ` ${paint(COLORS.muted, `${GLYPHS.api} ${formatDuration(api)}`)}` : '';
    add(4, `${ic(GLYPHS.duration, COLORS.muted)}${paint(COLORS.muted, formatDuration(duration))}${apiText}`);
  }

  return parts;
};

// Fila de rejilla "etiqueta barra %" + medidor ▓░ y cifra de tokens en el color del estado.
const gridParts = (icon, label, pct, tokensText, alert = '') => {
  const head = `${ic(icon, COLORS.accent)}${gridLabel(label)}`;
  if (pct === null) return [{ priority: 1, text: `${head} -` }];
  const state = ctxState(pct);
  const color = STATE_COLORS[state];
  const parts = [{ priority: 1, text: `${head} ${contextBar(pct)} ${paint(color, pct3(pct))}${stateFlag(state)}${alert}` }];
  if (tokensText) parts.push({ priority: 2, text: `${shadeMeter(pct / 100, color)} ${paint(COLORS.muted, tokensText)}` });
  return parts;
};

// Fila ctx: uso sobre la ventana total del modelo ("20% ◆ 203k/1M"). Sin tamaño de ventana,
// cae al % de Claude Code con su propio denominador.
const buildContextParts = (data) => {
  const alert = data?.exceeds_200k_tokens === true ? ` ${paint(COLORS.crit, '>200k')}` : '';
  const total = contextTotal(data);
  if (total) return gridParts(GLYPHS.ctx, 'ctx', total.pct, `${total.used}/${total.size}`, alert);
  const budget = contextBudget(data);
  return gridParts(GLYPHS.ctx, 'ctx', ctxUsedPct(data), budget && `${budget.used}/${budget.limit}`, alert);
};

// Fila cmp: uso hasta la auto-compactación ("51% ◆ 203k/399k"); null si no hay
// auto-compactación (el límite coincide con la ventana) o si ctx ya cayó al % de Claude Code.
const buildCompactParts = (data) => {
  const budget = contextBudget(data);
  if (!budget || !budget.auto || !contextTotal(data)) return null;
  return gridParts(GLYPHS.compact, 'cmp', ctxUsedPct(data), `${budget.used}/${budget.limit}`);
};

// Fila del prompt cache con etiquetas en lenguaje claro; null si Claude Code no lo informa.
const buildCacheParts = (data) => {
  const cache = data?.prompt_cache;
  if (!cache || typeof cache !== 'object') return null;
  const parts = [];
  const add = (priority, text) => text && parts.push({ priority, text });

  const warm = cache.warm !== false;
  const color = warm ? COLORS.cache : COLORS.warn;
  const ratio = num(cache.hit_ratio);
  // Tasa de aciertos como fila de rejilla "pc" (prompt cache), alineada con ctx/5h/7d.
  const label = `${ic(GLYPHS.cache, color)}${gridLabel('pc')}`;
  const cold = warm ? '' : ` ${paint(COLORS.warn, 'frío')}`;
  if (ratio !== null) {
    const pct = clamp(Math.round(ratio * 100), 0, 100);
    add(1, `${label} ${solidBar(pct, color)} ${paint(color, pct3(pct))}${cold}`);
  } else {
    add(1, `${label} -${cold}`);
  }

  // Tiempo hasta que expira el cache caliente.
  const expires = warm ? toDate(cache.expires_at) : null;
  const left = expires ? formatCountdown(expires) : null;
  if (left) add(2, `${ic(GLYPHS.ttl, COLORS.muted)}${paint(COLORS.muted, left)}`);

  // Fallos de cache y su causa principal.
  const misses = num(cache.misses) || 0;
  if (misses > 0) {
    const cause = str(cache.last_miss_cause?.causes?.[0]);
    const label = `${misses}${cause ? `: ${cause}` : ''}`;
    add(2, `${ic(GLYPHS.warn, COLORS.warn)}${paint(COLORS.warn, label)}`);
  }

  // Costo de recargar el cache si está frío o a punto de expirar.
  const recache = formatTokens(num(cache.recache_tokens_if_cold));
  const expiring = !warm || (expires !== null && expires.getTime() - Date.now() < RECACHE_WARN_MS);
  if (recache && recache !== '0' && expiring) {
    add(3, `${ic(GLYPHS.recache, COLORS.warn)}${paint(COLORS.warn, recache)}`);
  }

  // Llamadas a la API de la sesión.
  const requests = num(cache.requests);
  if (requests !== null && requests > 0) {
    add(3, `${ic(GLYPHS.requests, COLORS.muted)}${paint(COLORS.muted, String(requests))}`);
  }

  return parts;
};

// Rampa gradual por % usado: cian → amarillo → ámbar → rojo (sin depender de verde/rojo).
const USAGE_RAMP = [fg(45), fg(81), fg(229), fg(220), fg(214), fg(208), fg(203)];
const usageColor = (used) => USAGE_RAMP[clamp(Math.floor((clamp(used, 0, 100) / 100) * USAGE_RAMP.length), 0, USAGE_RAMP.length - 1)];

// Tiempo transcurrido de la ventana de un límite como medidor ▓░.
const timeMeter = (reset, windowMs, color) => shadeMeter(1 - (reset.getTime() - Date.now()) / windowMs, color);

// Reinicio de un límite: ↻ con color de la rampa y hora en gris.
const resetLabel = (when, color) => (when ? `${paint(color, GLYPHS.reset)} ${paint(COLORS.muted, when)}` : '');

// Filas 3 y 4: "icono etiqueta barra % restante reinicio", con columnas alineadas.
// `extra` (proyección de agotamiento) solo se añade si cabe en el marco.
const buildLimitRow = (icon, label, limit, windowMs, formatReset) => {
  const left = limitLeft(limit);
  if (left === null) return null;
  const state = leftState(left);
  const color = STATE_COLORS[state];
  const reset = toDate(limit.resets_at);
  const when = reset ? formatReset(reset) : null;
  // "◆ ▓▓░░░ ↻ 1h06m": tiempo transcurrido de la ventana y reinicio, coloreados por uso.
  const rampColor = usageColor(100 - left);
  const resetText = reset ? `${SEP}${timeMeter(reset, windowMs, rampColor)} ${resetLabel(when, rampColor)}` : '';
  const projection = projectExhaustion(limit, windowMs);
  return {
    text: `${ic(icon, COLORS.accent)}${gridLabel(label)} ${solidBar(left, color)} ${paint(color, pct3(left))}${stateFlag(state)}${resetText}`,
    extra: projection ? ` ${ic(GLYPHS.burn, COLORS.warn)}${paint(COLORS.warn, `~agota ${projection}`)}` : '',
  };
};

// Fila opcional: spend limit del gateway (porcentaje usado, que puede superar 100).
const buildSpendRow = (data) => {
  const spend = data?.rate_limits?.spend_limit;
  const used = num(spend?.used_percentage);
  if (used === null) return null;
  const rounded = Math.round(used);
  const state = leftState(100 - rounded);
  const color = STATE_COLORS[state];
  const usedUsd = num(spend.used_usd);
  const limitUsd = num(spend.limit_usd);
  const amount = usedUsd !== null && limitUsd !== null ? ` ${paint(COLORS.muted, `$${usedUsd.toFixed(2)}/$${limitUsd.toFixed(2)}`)}` : '';
  const reset = toDate(spend.resets_at);
  const when = reset ? formatCountdown(reset) || `${DAYS[reset.getDay()]} ${hhmm(reset)}` : null;
  const resetText = when ? ` ${resetLabel(when, usageColor(rounded))}` : '';
  const text = `${ic(GLYPHS.spend, COLORS.money)}${gridLabel('usd')} ${solidBar(clamp(rounded, 0, 100), color)} ${paint(color, pct3(rounded))}${stateFlag(state)}${amount}${resetText}`;
  return { text, extra: '' };
};

// Pie: sesión (completa) | thinking | style | versión | reloj.
const buildMetaParts = (data) => {
  const parts = [];
  const add = (priority, text) => text && parts.push({ priority, text });

  const session = str(data?.session_name);
  if (session) add(1, `${ic(GLYPHS.session, COLORS.session)}${paint(COLORS.session, session)}`);
  // Sin nombre de sesión: etiqueta provisional en gris (se reemplaza al usar /rename).
  if (!session) add(1, `${ic(GLYPHS.sessionNew, COLORS.muted)}${paint(COLORS.muted, 'sesión nueva')}`);
  const thinking = data?.thinking?.enabled;
  if (typeof thinking === 'boolean') {
    const color = thinking ? COLORS.ok : COLORS.muted;
    add(2, `${ic(GLYPHS.think, color)}${paint(color, 'think')}`);
  }
  const style = str(data?.output_style?.name);
  if (style && style.toLowerCase() !== 'default') add(3, `${ic(GLYPHS.style, COLORS.branch)}${paint(COLORS.muted, style)}`);
  const version = str(data?.version);
  if (version) add(4, `${ic(GLYPHS.version, COLORS.muted)}${paint(COLORS.muted, `v${version}`)}`);
  add(5, `${ic(GLYPHS.clock, COLORS.muted)}${paint(COLORS.muted, hhmm(new Date()))}`);

  return parts;
};

// Gravedad global: 0 sano, 1 aviso, 2 crítico (contexto, límites o más de 200k tokens).
const severity = (data) => {
  const ctx = ctxUsedPct(data);
  const states = [
    ctx !== null ? ctxState(ctx) : 0,
    ...[limitLeft(data?.rate_limits?.five_hour), limitLeft(data?.rate_limits?.seven_day)]
      .filter((v) => v !== null)
      .map(leftState),
  ];
  if (data?.exceeds_200k_tokens === true) return 2;
  return Math.max(...states);
};

// Ensamblado del marco; todas las líneas miden `inner + FRAME_PADDING` celdas.
const makeFrame = (color, inner) => {
  const edge = (glyph) => paint(color, glyph);
  const rule = (n) => paint(color, '─'.repeat(Math.max(0, n)));
  return {
    top: (title, right) => {
      const rightWidth = right ? cellWidth(right) + 3 : 0;
      const fill = inner - 1 - cellWidth(title) - rightWidth;
      const rightText = right ? ` ${right} ${rule(1)}` : '';
      return `${edge('╭─')} ${title} ${rule(fill)}${rightText}${edge('╮')}`;
    },
    divider: () => `${edge('├')}${rule(inner + 2)}${edge('┤')}`,
    row: (content) => `${edge('│')} ${content}${' '.repeat(Math.max(0, inner - cellWidth(content)))} ${edge('│')}`,
    bottom: (meta) => {
      if (!meta) return `${edge('╰')}${rule(inner + 2)}${edge('╯')}`;
      return `${edge('╰─')} ${meta} ${rule(inner - cellWidth(meta) - 1)}${edge('╯')}`;
    },
  };
};

const render = (data) => {
  const columns = Number.parseInt(process.env.COLUMNS, 10);
  const framed = !(columns > 0 && columns < MIN_FRAME_COLUMNS);

  const right = buildPullRequest(data);
  const rightWidth = right ? cellWidth(right) : 0;
  let titleParts = buildTitleParts(data);
  const modelParts = buildModelParts(data);
  const contextParts = buildContextParts(data);
  const compactParts = buildCompactParts(data);
  const metaParts = buildMetaParts(data);
  const cacheParts = buildCacheParts(data);
  const fixedRows = [
    buildLimitRow(GLYPHS.five, '5h', data?.rate_limits?.five_hour, FIVE_HOUR_MS, (d) => formatCountdown(d) || hhmm(d)),
    buildLimitRow(GLYPHS.seven, '7d', data?.rate_limits?.seven_day, SEVEN_DAY_MS, (d) => `${DAYS[d.getDay()]} ${hhmm(d)}`),
    buildSpendRow(data),
  ].filter(Boolean);

  // Espacio que el marco reserva junto al título y al pie (relleno mínimo y borde).
  const titleReserve = framed ? 2 + (right ? rightWidth + 3 : 0) : right ? rightWidth + 1 : 0;
  const metaReserve = framed ? 2 : 0;

  // Si el título con la ruta completa no cabe, se usa solo el nombre del proyecto: así la rama
  // (prioridad 2) sigue visible sin truncar texto.
  const titleCeiling = (framed ? Math.min(MAX_INNER, columns > 0 ? columns - FRAME_PADDING : MAX_INNER) : columns) - titleReserve;
  if (powerWidth(titleParts.filter((p) => p.priority <= 2)) > titleCeiling) titleParts = buildTitleParts(data, true);

  let inner = columns;
  if (framed) {
    const base = clamp((columns > 0 ? columns : DEFAULT_COLUMNS) - FRAME_PADDING, MIN_INNER, MAX_INNER);
    const required = Math.max(
      powerWidth(titleParts.filter((p) => p.priority <= 1)) + titleReserve,
      minWidth(modelParts, SEP),
      minWidth(contextParts, SEP),
      compactParts ? minWidth(compactParts, SEP) : 0,
      cacheParts ? minWidth(cacheParts, SEP) : 0,
      minWidth(metaParts, SEP) + metaReserve,
      ...fixedRows.map((row) => cellWidth(row.text)),
    );
    const cap = columns > 0 ? columns - FRAME_PADDING : Infinity;
    inner = Math.max(base, Math.min(required, cap));
  }

  const title = powerline(titleParts, inner - titleReserve);
  // Filas fijas: la proyección de agotamiento solo se añade si cabe (nunca se trunca).
  const limitRows = fixedRows.map(({ text, extra }) =>
    extra && (!(inner > 0) || cellWidth(text + extra) <= inner) ? text + extra : text,
  );
  const cacheRow = cacheParts ? fitParts(cacheParts, SEP, inner) : null;
  const compactRow = compactParts ? fitParts(compactParts, SEP, inner) : null;
  const body = [fitParts(modelParts, SEP, inner), fitParts(contextParts, SEP, inner), compactRow, ...limitRows, cacheRow].filter(Boolean);
  const meta = fitParts(metaParts, SEP, inner - metaReserve);

  // Divisor entre el título y la fila del modelo: ├───┤ con marco; regla tenue sin él.
  if (!framed) {
    const head = right ? `${title} ${right}` : title;
    const rule = paint(COLORS.empty, '─'.repeat(Math.max(1, cellWidth(head))));
    return [head, rule, ...body, meta].filter(Boolean).join('\n');
  }

  const frame = makeFrame(STATE_COLORS[severity(data)], inner);
  return [frame.top(title, right), frame.divider(), ...body.map(frame.row), frame.bottom(meta)].join('\n');
};

if (process.argv[2] === '--refresh-git') {
  // Proceso en segundo plano lanzado por gitInfo(): actualiza la caché de git y termina.
  refreshGit(process.argv[3]);
} else {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => (raw += chunk));
  process.stdin.on('end', () => {
    let data = {};
    try {
      data = JSON.parse(raw);
    } catch {
      // JSON ausente o inválido: se renderiza con valores por defecto.
    }
    process.stdout.write(render(data));
  });
}
