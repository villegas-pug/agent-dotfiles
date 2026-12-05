#!/usr/bin/env node
// Status line HUD con marco (╭╮╰╯):
//   título  ◈ usuario ➜ proyecto ⎇ rama …                         PR #n
//   fila 1  modelo · esfuerzo | costo, líneas, duración
//   fila 2  ctx barra % /tamaño (tokens) | cache
//   fila 3  5h  barra % restante, reinicio
//   fila 4  7d  barra % restante, reinicio
//   fila 5  spend limit (solo con gateway)
//   pie     thinking | sesión | output style | versión
// El color del marco refleja la gravedad (cian, ámbar, rojo). Con menos de
// MIN_FRAME_COLUMNS columnas degrada a líneas sin marco.
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ESC = '\x1b';
const RESET = `${ESC}[0m`;
const paint = (code, text) => `${ESC}[${code}m${text}${RESET}`;
const DAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

// Todos los iconos en un solo lugar: si la fuente rinde mal alguno, se cambia aquí.
const GLYPHS = {
  user: '◈',
  model: '◆',
  effort: '⟡',
  fast: '⚡',
  to: '➜',
  sub: '↳',
  branch: '⎇',
  reset: '↻',
  time: '▸',
  cache: '◷',
  on: '●',
  off: '○',
  sep: '│',
  barFull: '━',
  barEmpty: '╌',
};

const SEP = paint('90', ` ${GLYPHS.sep} `);
const DIM = '90';

// Marco: ancho interior entre MIN_INNER y MAX_INNER; por debajo, sin marco.
const MIN_INNER = 44;
const MAX_INNER = 76;
const DEFAULT_COLUMNS = 80;
const FRAME_PADDING = 4; // "│ " + " │"
const MIN_FRAME_COLUMNS = MIN_INNER + FRAME_PADDING;
// Cian neón sano, ámbar en aviso, rojo en crítico.
const FRAME_COLORS = ['38;5;45', '33', '31'];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const pct3 = (n) => `${String(n).padStart(3)}%`;

// Ancho visible en celdas: sin ANSI ni OSC 8, y con iconos anchos (⚡, emojis) como 2.
const ANSI_RE = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b\x07]*(?:\x07|\x1b\\)/g;
const WIDE_RE = /[☔☕⚡✅❌\u{1f300}-\u{1faff}]/u;
const cellWidth = (s) => {
  let width = 0;
  for (const ch of s.replace(ANSI_RE, '')) width += WIDE_RE.test(ch) ? 2 : 1;
  return width;
};

// Enlace clicable (OSC 8); los terminales sin soporte lo ignoran.
const hyperlink = (url, text) => `${ESC}]8;;${url}${ESC}\\${text}${ESC}]8;;${ESC}\\`;

// Recorta texto plano a `n` caracteres: conserva el final (rutas) o el inicio (nombres).
const ellipsizeStart = (s, n) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s);
const ellipsizeEnd = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Nivel de esfuerzo: más intenso cuanto mayor es el razonamiento.
const EFFORT_COLORS = { low: '90', medium: '36', high: '33', xhigh: '38;5;208', max: '31' };

// Verde sano, amarillo medio, rojo bajo (sobre porcentaje restante).
const pctColor = (p) => (p >= 40 ? '32' : p >= 15 ? '33' : '31');

// Barra fina (glifo, no fondo) para que las filas contiguas no se fundan en un bloque.
// Semáforo del contexto según uso: color de primer plano.
const BAR_CELLS = 10;
const barTheme = (usedPct) => (usedPct < 50 ? '32' : usedPct < 80 ? '33' : '31');
const bar = (pct, fg) => {
  const filled = Math.round((pct / 100) * BAR_CELLS);
  const part = (color, glyph, n) => (n > 0 ? paint(color, glyph.repeat(n)) : '');
  return part(fg, GLYPHS.barFull, filled) + part(DIM, GLYPHS.barEmpty, BAR_CELLS - filled);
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

// Rama git y archivos sucios, cacheado unos segundos para no lanzar git en cada refresco.
const GIT_CACHE_TTL_MS = 5000;
const gitInfo = (cwd) => {
  if (!cwd) return null;
  const cacheFile = path.join(os.tmpdir(), `claude-statusline-git-${crypto.createHash('md5').update(cwd).digest('hex')}.json`);
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (Date.now() - cached.at < GIT_CACHE_TTL_MS) return cached.info;
  } catch {
    // Sin caché válida: se consulta git.
  }
  let info = null;
  try {
    const out = execFileSync('git', ['-C', cwd, '--no-optional-locks', 'status', '--porcelain=v1', '-b'], {
      encoding: 'utf8',
      timeout: 500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [header, ...files] = out.split('\n').filter(Boolean);
    const branch = header.replace(/^## /, '').replace(/^No commits yet on /, '').split(/\.\.\.|\s/)[0];
    info = { branch: branch === 'HEAD' ? 'detached' : branch, dirty: files.length };
  } catch {
    // No es repositorio, git ausente o timeout: se omite el segmento.
  }
  try {
    fs.writeFileSync(cacheFile, JSON.stringify({ at: Date.now(), info }));
  } catch {
    // Caché opcional.
  }
  return info;
};

// Une partes con prioridad (menor = se conserva primero) descartando las de mayor
// prioridad hasta caber en `max` celdas. Devuelve null si no queda ninguna parte.
const fitParts = (parts, sep, max) => {
  const kept = parts.slice();
  const width = () => cellWidth(kept.map((p) => p.text).join(sep));
  while (max > 0 && kept.length > 1 && width() > max) {
    const worst = Math.max(...kept.map((p) => p.priority));
    if (worst <= 1) break;
    kept.splice(kept.map((p) => p.priority).lastIndexOf(worst), 1);
  }
  return kept.length ? kept.map((p) => p.text).join(sep) : null;
};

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

// Título (borde superior): usuario ➜ proyecto, git y estado de sesión.
const buildTitle = (data, max) => {
  const user = (os.userInfo().username || process.env.USERNAME || '').split('\\').pop();
  const cwd = str(data?.workspace?.current_dir) || str(data?.cwd);
  const proj = str(data?.workspace?.project_dir) || cwd || '';
  const prefix = `${GLYPHS.user} @${user} ${GLYPHS.to} `;
  const projText = ellipsizeStart(shortenHome(proj), Math.max(8, max - cellWidth(prefix)));
  const parts = [
    {
      priority: 1,
      text: `${paint(FRAME_COLORS[0], GLYPHS.user)} ${paint('38;5;209', `@${user}`)} ${paint('32', GLYPHS.to)} ${paint('36', projText)}`,
    },
  ];
  const add = (priority, text) => text && parts.push({ priority, text });

  const sub = cwd && proj ? relativeSubdir(cwd, proj) : null;
  if (sub) add(3, `${paint(DIM, GLYPHS.sub)} ${paint('36', sub)}`);

  const git = gitInfo(cwd);
  if (git) {
    const dirty = git.dirty > 0 ? ` ${paint('33', `±${git.dirty}`)}` : '';
    add(2, `${paint('35', `${GLYPHS.branch} ${git.branch}`)}${dirty}`);
  }

  const worktree = str(data?.workspace?.git_worktree);
  if (worktree) add(4, paint(DIM, `wt:${worktree}`));
  const agent = str(data?.agent?.name);
  if (agent) add(4, paint(DIM, `agent:${agent}`));
  const vim = str(data?.vim?.mode);
  if (vim) add(4, paint(DIM, vim.toLowerCase()));
  const extraDirs = Array.isArray(data?.workspace?.added_dirs) ? data.workspace.added_dirs.length : 0;
  if (extraDirs > 0) add(5, paint(DIM, `+${extraDirs} dirs`));

  return fitParts(parts, ' ', max);
};

// Insignia del PR/MR abierto (borde superior derecho).
const PR_STATES = {
  approved: ['32', '✓'],
  pending: ['33', '…'],
  changes_requested: ['31', '✗'],
  draft: [DIM, '◌'],
};
const buildPullRequest = (data) => {
  const n = num(data?.pr?.number);
  if (n === null) return null;
  const label = `${data.pr.kind === 'mr' ? 'MR' : 'PR'} #${n}`;
  const url = str(data.pr.url);
  const [color, icon] = PR_STATES[data.pr.review_state] || [null, null];
  const badge = paint('35', url ? hyperlink(url, label) : label);
  return icon ? `${badge} ${paint(color, icon)}` : badge;
};

// Fila 1: modelo · esfuerzo | costo, líneas y duración.
const buildModelRow = (data, max) => {
  const parts = [];
  const model = str(data?.model?.display_name);
  if (model) {
    const effort = str(data?.effort?.level);
    const effortText = effort ? ` ${paint(DIM, GLYPHS.effort)} ${paint(EFFORT_COLORS[effort] || '37', effort)}` : '';
    const fast = data?.fast_mode === true ? ` ${paint('33', GLYPHS.fast)}` : '';
    parts.push({ priority: 1, text: `${paint(FRAME_COLORS[0], GLYPHS.model)} ${paint('1', model)}${effortText}${fast}` });
  }

  const session = [];
  const cost = num(data?.cost?.total_cost_usd);
  if (cost !== null) session.push(`$${cost.toFixed(2)}`);
  const added = num(data?.cost?.total_lines_added) || 0;
  const removed = num(data?.cost?.total_lines_removed) || 0;
  if (added || removed) session.push(`${paint('32', `+${added}`)} ${paint('31', `−${removed}`)}`);
  const duration = num(data?.cost?.total_duration_ms);
  if (duration !== null) {
    const api = num(data?.cost?.total_api_duration_ms);
    session.push(paint(DIM, `${GLYPHS.time} ${formatDuration(duration)}${api ? ` (api ${formatDuration(api)})` : ''}`));
  }
  if (session.length) parts.push({ priority: 2, text: session.join(' ') });

  return fitParts(parts, SEP, max);
};

// Fila 2: contexto (barra, %, tamaño, tokens) | prompt cache.
const buildContextRow = (data, max) => {
  const parts = [];
  const label = paint(DIM, 'ctx');
  const used = ctxUsedPct(data);
  if (used !== null) {
    const fg = barTheme(used);
    const size = formatSize(num(data?.context_window?.context_window_size));
    const tokens = formatSize(num(data?.context_window?.total_input_tokens));
    const sizeText = size ? paint(DIM, `/${size}`) : '';
    const tokensText = tokens ? ` ${paint(DIM, `(${tokens})`)}` : '';
    const alert = data?.exceeds_200k_tokens === true ? ` ${paint('31', '!')}` : '';
    parts.push({ priority: 1, text: `${label} ${bar(used, fg)} ${paint(fg, pct3(used))}${sizeText}${tokensText}${alert}` });
  } else {
    parts.push({ priority: 1, text: `${label} -` });
  }

  // Prompt cache: verde si está caliente, amarillo si expiró; muestra el TTL restante.
  const ratio = num(data?.prompt_cache?.hit_ratio);
  if (ratio !== null) {
    const warm = data.prompt_cache.warm !== false;
    const expires = warm ? toDate(data.prompt_cache.expires_at) : null;
    const left = expires ? formatCountdown(expires) : null;
    const ttl = left ? ` ${paint(DIM, `${GLYPHS.cache}${left}`)}` : '';
    parts.push({ priority: 3, text: `cache ${paint(warm ? '32' : '33', `${Math.round(ratio * 100)}%`)}${ttl}` });
  }

  return fitParts(parts, SEP, max);
};

// Filas 3 y 4: "etiqueta barra % restante reinicio", con columnas alineadas.
const buildLimitRow = (label, limit, formatReset) => {
  const left = limitLeft(limit);
  if (left === null) return null;
  const fg = pctColor(left);
  const reset = toDate(limit.resets_at);
  const when = reset ? formatReset(reset) : null;
  const resetText = when ? ` ${paint(DIM, `${GLYPHS.reset}${when}`)}` : '';
  return `${paint(DIM, label)} ${bar(left, fg)} ${paint(fg, pct3(left))} ${paint(DIM, 'left')}${resetText}`;
};

// Fila opcional: spend limit del gateway (porcentaje usado, que puede superar 100).
const buildSpendRow = (data) => {
  const spend = data?.rate_limits?.spend_limit;
  const used = num(spend?.used_percentage);
  if (used === null) return null;
  const rounded = Math.round(used);
  const fg = pctColor(100 - rounded);
  const usedUsd = num(spend.used_usd);
  const limitUsd = num(spend.limit_usd);
  const amount = usedUsd !== null && limitUsd !== null ? ` ${paint(DIM, `$${usedUsd.toFixed(2)}/$${limitUsd.toFixed(2)}`)}` : '';
  const reset = toDate(spend.resets_at);
  const when = reset ? formatCountdown(reset) || `${DAYS[reset.getDay()]} ${hhmm(reset)}` : null;
  const resetText = when ? ` ${paint(DIM, `${GLYPHS.reset}${when}`)}` : '';
  return `${paint(DIM, ' $ ')} ${bar(clamp(rounded, 0, 100), fg)} ${paint(fg, pct3(rounded))} ${paint(DIM, 'used')}${amount}${resetText}`;
};

// Pie: thinking | sesión | output style | versión.
const buildMeta = (data, max) => {
  const parts = [];
  const thinking = data?.thinking?.enabled;
  if (typeof thinking === 'boolean') {
    parts.push({ priority: 1, text: thinking ? `think ${paint('32', GLYPHS.on)}` : paint(DIM, `think ${GLYPHS.off}`) });
  }
  const session = str(data?.session_name);
  if (session) parts.push({ priority: 2, text: paint(DIM, `sesión ${ellipsizeEnd(session, 24)}`) });
  const style = str(data?.output_style?.name);
  if (style && style.toLowerCase() !== 'default') parts.push({ priority: 3, text: paint(DIM, `style ${style}`) });
  const version = str(data?.version);
  if (version) parts.push({ priority: 4, text: paint(DIM, `v${version}`) });
  return fitParts(parts, SEP, max);
};

// Gravedad global: 0 sano, 1 aviso, 2 crítico (contexto, límites o más de 200k tokens).
const severity = (data) => {
  const ctx = ctxUsedPct(data);
  const lefts = [limitLeft(data?.rate_limits?.five_hour), limitLeft(data?.rate_limits?.seven_day)].filter((v) => v !== null);
  if (data?.exceeds_200k_tokens === true || (ctx !== null && ctx >= 80) || lefts.some((v) => v < 15)) return 2;
  if ((ctx !== null && ctx >= 50) || lefts.some((v) => v < 40)) return 1;
  return 0;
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
  const inner = framed ? clamp((columns > 0 ? columns : DEFAULT_COLUMNS) - FRAME_PADDING, MIN_INNER, MAX_INNER) : columns;

  const right = buildPullRequest(data);
  const rightWidth = right ? cellWidth(right) : 0;
  const titleMax = framed ? inner - 2 - (right ? rightWidth + 3 : 0) : inner - (right ? rightWidth + 1 : 0);
  const title = buildTitle(data, titleMax);
  const body = [
    buildModelRow(data, inner),
    buildContextRow(data, inner),
    buildLimitRow(' 5h', data?.rate_limits?.five_hour, (d) => formatCountdown(d) || hhmm(d)),
    buildLimitRow(' 7d', data?.rate_limits?.seven_day, (d) => `${DAYS[d.getDay()]} ${hhmm(d)}`),
    buildSpendRow(data),
  ].filter(Boolean);
  const meta = buildMeta(data, framed ? inner - 2 : inner);

  if (!framed) return [right ? `${title} ${right}` : title, ...body, meta].filter(Boolean).join('\n');

  const frame = makeFrame(FRAME_COLORS[severity(data)], inner);
  return [frame.top(title, right), ...body.map(frame.row), frame.bottom(meta)].join('\n');
};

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
