// Menú «PowerShell» (solo Windows): dependencias, fuentes, perfil y tema, y fragmento de Windows Terminal.
// Recibe el estado (S) y las acciones (A); no escribe en disco por sí misma: instalar siempre pasa por un plan confirmado.
import { h } from "./dom.js";
import { chip, btn, notice } from "./components.js";
import { DEP_LABEL, depSeverity } from "../deps.js";
import { FONT_LABEL, fontSeverity, FONTS_RESTART_NOTE, wtFontFaces, faceInRepo } from "../fonts.js";
import { LINK_LABEL, linkSeverity, psLinkRows } from "../links.js";
import { plural } from "../util.js";

const panel = (title, badge, ...kids) => h("section", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", null, title), badge), ...kids);
const list = (...lines) => h("div", { class: "pad" }, h("div", { class: "dry" }, ...lines));
const line = (state, text, sub) => h("div", { class: "dry-line" }, state, h("span", { class: "op-path ellip", title: text }, text), sub ? h("span", { class: "muted small ellip" }, sub) : null);
const actions = (...btns) => h("div", { class: "row gap pad wrap" }, ...btns);
const counter = (loaded, pending, error) => (error ? chip("bad", "Error") : chip(!loaded ? "info" : pending ? "warn" : "ok", !loaded ? "Comprobando…" : pending ? plural(pending, "pendiente", "pendientes") : "Al día"));

/** Nº de elementos que requieren acción en este menú (insignia del menú lateral). */
export function powershellPending(S) {
  const deps = (S.deps?.items || []).filter((d) => d.state !== "ok").length;
  const fonts = (S.fonts?.items || []).filter((f) => f.state !== "installed").length;
  const links = psLinkRows(S.doctor?.rows).filter((r) => r.state !== "linked").length;
  return deps + fonts + links;
}

export function powershellView(S, A) {
  const deps = S.deps?.items || [];
  const fonts = S.fonts;
  const pendingDeps = deps.filter((d) => d.state !== "ok").length;
  const pendingFonts = (fonts?.items || []).filter((f) => f.state !== "installed").length;
  const links = psLinkRows(S.doctor?.rows);
  const unlinked = links.filter((r) => r.state !== "linked").length;
  const tilde = (p) => (p || "").replace(S.home, "~");
  const faces = S.wtFragment ? wtFontFaces(S.wtFragment) : [];

  const depsPanel = panel("Dependencias", counter(S.deps, pendingDeps, S.depsError),
    S.depsError ? notice("bad", S.depsError) : null,
    ...(S.deps?.warnings || []).map((w) => notice("warn", w)),
    S.deps ? list(...deps.map((d) => line(chip(depSeverity(d.state), DEP_LABEL[d.state]), d.version ? `${d.name} ${d.version}` : d.name, d.found.length ? `instalado: ${d.found.join(", ")}` : "")))
      : h("p", { class: "muted small pad" }, S.depsError ? "" : "Comprobando…"),
    actions(btn("Instalar faltantes", () => A.installDeps(), { variant: "primary", iconName: "down", disabled: !S.deps || !pendingDeps })));

  const fontsPanel = panel("Fuentes", counter(fonts, pendingFonts, S.fontsError),
    S.fontsError ? notice("bad", S.fontsError) : null,
    !fonts ? h("p", { class: "muted small pad" }, S.fontsError ? "" : "Comprobando…")
      : fonts.empty ? h("p", { class: "muted small pad" }, "Sin fuentes en el repo: deja los .ttf, .otf o .ttc en powershell/fonts/ (admite subcarpetas).")
        : list(...fonts.items.map((f) => line(chip(fontSeverity(f.state), FONT_LABEL[f.state]), f.rel, f.error || f.family || ""))),
    pendingFonts ? notice("info", FONTS_RESTART_NOTE) : null,
    h("p", { class: "muted small pad" }, "Se instalan por usuario, sin administrador. La app nunca desinstala fuentes."),
    actions(btn("Instalar fuentes", () => A.installFonts(), { variant: "primary", iconName: "down", disabled: !fonts || !pendingFonts })));

  const profilePanel = panel("Perfil y tema", chip(unlinked ? "warn" : "ok", unlinked ? plural(unlinked, "sin enlazar", "sin enlazar") : "Enlazados"),
    notice("warn", "El perfil de PowerShell se reemplaza sin respaldo al enlazar: si tienes uno propio, guárdalo antes."),
    links.length ? list(...links.map((r) => line(chip(linkSeverity(r.state), LINK_LABEL[r.state] || r.state), tilde(r.target), r.source)))
      : h("p", { class: "muted small pad" }, "Sin datos de la auditoría (o el destino está omitido en Enlaces)."),
    h("p", { class: "muted small pad" }, "«Enlazar» ejecuta install.ps1 completo y muestra antes la simulación."),
    actions(btn(unlinked ? "Enlazar pendientes" : "Volver a enlazar", A.link, { iconName: "link" })));

  const wtPanel = panel("Windows Terminal", faces.length ? chip(faces.every((f) => faceInRepo(f, fonts?.items)) ? "ok" : "warn", plural(faces.length, "fuente usada", "fuentes usadas")) : null,
    S.wtFragment == null ? h("p", { class: "muted small pad" }, "Falta powershell/windows-terminal.fragment.json en el clon.") : h("div", { class: "pad ps-fill" },
      h("p", { class: "muted small" }, "Es solo un fragmento: fusiónalo a mano en el settings.json de Windows Terminal. La app no lo modifica."),
      faces.length ? h("div", { class: "row gap wrap" }, faces.map((f) => chip(faceInRepo(f, fonts?.items) ? "ok" : "warn", `${f} · ${faceInRepo(f, fonts?.items) ? "en powershell/fonts/" : "no está en el repo"}`))) : null,
      h("pre", { class: "code-view" }, S.wtFragment)),
    S.wtFragment != null ? actions(btn("Copiar fragmento", A.copyWt, { iconName: "adopt" })) : null);

  return h("div", { class: "page fit ps-page" },
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, "PowerShell"), h("p", { class: "muted" }, "Dependencias, fuentes, perfil y tema de este equipo. Instalar siempre muestra antes lo que se hará y pide confirmación.")),
      h("div", { class: "head-actions" },
        btn("Actualizar", A.refresh, { iconName: "refresh" }),
        btn("Configurar todo", A.setupAll, { variant: "primary", iconName: "link", disabled: !S.deps && !S.fonts, title: "Dependencias, fuentes y enlaces, con una confirmación por etapa" }))),
    h("div", { class: "ps-grid" }, h("div", { class: "ps-col" }, depsPanel, profilePanel), h("div", { class: "ps-col" }, fontsPanel, wtPanel)));
}
