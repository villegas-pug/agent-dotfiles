// Pantallas previas a la app: instalar, permiso y asistente de clon (equipo nuevo).
import { h, icon } from "./dom.js";
import { btn, notice, chip } from "./components.js";
import { DEP_LABEL, depSeverity } from "../deps.js";
import { FONTS_RESTART_NOTE } from "../fonts.js";

const frame = (...kids) => h("div", { class: "onboard" }, h("div", { class: "onboard-card" }, h("div", { class: "brand big" }, h("span", { class: "logo" }), h("span", null, "Dotfiles Manager")), ...kids));

export function installScreen(state, onClick) {
  const canAct = state === "available" || state === "installed";
  return frame(
    h("h1", null, "Instala la app para usarla"),
    h("p", { class: "muted" }, "Dotfiles Manager lee y sincroniza tus skills, agentes y comandos en disco, así que funciona como app de escritorio de Claude."),
    canAct ? btn(state === "installed" ? "Abrir la app" : "Instalar como app", onClick, { variant: "primary", iconName: "laptop" })
      : notice("info", "Ábrela desde la app de escritorio de Claude y elige «Instalar como app» en el menú del artefacto."));
}

export function permissionScreen(state, onClick) {
  if (state === "unavailable") {
    return frame(h("h1", null, "Acceso no disponible"),
      notice("warn", "Claude no permite el acceso completo en esta ventana. El artefacto debe ser privado y de tu organización, y la app debe tener la sesión iniciada. Vuelve a intentarlo en unos segundos."),
      btn("Reintentar", onClick, { iconName: "refresh" }));
  }
  return frame(
    h("h1", null, "Permite el acceso a tus archivos"),
    h("p", { class: "muted" }, "La app necesita leer y escribir tu clon de agent-dotfiles y ejecutar git y pwsh. Antes de cambiar algo siempre te muestra el plan y lo que se reemplaza va a la papelera."),
    btn(state === "denied" ? "Gestionar permisos" : "Conceder acceso", onClick, { variant: "primary", iconName: "check" }));
}

const check = (label, st) => h("li", { class: `req ${st?.ok ? "ok" : st ? "bad" : "pending"}` },
  h("span", { class: "req-icon" }, st ? icon(st.ok ? "check" : "alert", 14) : h("span", { class: "spinner" })),
  h("span", null, label), st?.detail ? h("span", { class: "muted small" }, st.detail) : null);

/** Barra de pasos del asistente: en Windows incluye «Dependencias y fuentes» antes de los enlaces. */
const stepsLine = (O, current) => {
  const names = [["clone", "Clon"], ...(O.platform === "win32" ? [["deps", "Dependencias y fuentes"]] : []), ["link", "Enlaces"], ["done", "Listo"]];
  const at = names.findIndex(([id]) => id === current);
  return h("ol", { class: "steps-line" }, names.map(([, label], i) => h("li", { class: i < at ? "done" : i === at ? "on" : "" }, label)));
};

/** O = estado del asistente; A = acciones del asistente. */
export function onboardScreen(O, A) {
  if (O.step === "deps") {
    const items = O.deps?.items || [];
    const fonts = O.fonts;
    const pendingFonts = (fonts?.items || []).filter((f) => f.state !== "installed");
    const pending = items.filter((d) => d.state !== "ok").length + pendingFonts.length;
    const loading = !O.deps && !O.fonts && !O.depsError;
    return frame(
      stepsLine(O, "deps"),
      h("h1", null, "Dependencias y fuentes"),
      h("p", { class: "muted" }, "El perfil de PowerShell usa oh-my-posh, los módulos de powershell/modules.json y las fuentes de powershell/fonts/. Se instalan solo para tu usuario, sin administrador."),
      O.checks?.winget ? h("ul", { class: "reqs" }, check("winget", O.checks.winget)) : null,
      loading ? h("p", { class: "muted" }, "Comprobando…") : h("div", { class: "dry tall" },
        items.map((d) => h("div", { class: "dry-line" }, chip(depSeverity(d.state), DEP_LABEL[d.state]), h("span", { class: "op-path" }, d.version ? `${d.name} ${d.version}` : d.name))),
        fonts?.empty ? h("p", { class: "muted small" }, "Sin fuentes en el repo (powershell/fonts/).")
          : fonts?.items?.length ? h("div", { class: "dry-line" }, chip(pendingFonts.length ? "warn" : "ok", pendingFonts.length ? `${pendingFonts.length} por instalar` : "instaladas"), h("span", { class: "op-path" }, `${fonts.items.length} fuentes en powershell/fonts/`)) : null),
      pendingFonts.length ? notice("info", FONTS_RESTART_NOTE) : null,
      O.depsError ? notice("bad", O.depsError) : null,
      O.error ? notice("bad", O.error) : null,
      h("div", { class: "row gap" },
        btn(pending ? "Instalar faltantes" : "Continuar", pending ? A.installMachine : A.toLink, { variant: "primary", iconName: "check", busy: O.busy, disabled: loading }),
        pending ? btn("Omitir por ahora", A.toLink, { disabled: O.busy }) : null));
  }
  if (O.step === "link") {
    return frame(
      stepsLine(O, "link"),
      h("h1", null, "Enlaza este equipo"),
      h("p", { class: "muted" }, "install.ps1 crea enlaces desde ~/.claude, ~/.codex y ~/.config/opencode hacia el clon. Esta es la simulación:"),
      O.dry ? h("div", { class: "dry tall" }, O.dry.lines.length
        ? O.dry.lines.map((l) => h("div", { class: "dry-line" }, chip(l.verb.startsWith("would") ? "warn" : "ok", l.label), h("span", { class: "op-path" }, l.target)))
        : h("p", { class: "muted" }, "No hay nada que enlazar: todo está al día.")) : h("p", { class: "muted" }, "Simulando…"),
      O.error ? notice("bad", O.error) : null,
      h("div", { class: "row gap" }, btn("Enlazar ahora", A.install, { variant: "primary", iconName: "link", busy: O.busy, disabled: !O.dry }), btn("Omitir por ahora", A.finish)));
  }
  const reqs = O.checks || {};
  const existing = h("section", { class: `choice ${O.mode === "existing" ? "on" : ""}` },
    h("h2", null, icon("folder", 18), "Ya tengo un clon"),
    h("label", { for: "ob-path" }, "Carpeta del clon"),
    h("input", { id: "ob-path", type: "text", value: O.path, oninput: (e) => { O.path = e.target.value; } }),
    btn("Usar esta carpeta", A.useExisting, { variant: O.mode === "existing" ? "primary" : "", busy: O.busy && O.mode === "existing" }));
  const clone = h("section", { class: `choice ${O.mode === "clone" ? "on" : ""}` },
    h("h2", null, icon("cloud", 18), "Equipo nuevo: clonar desde GitHub"),
    h("label", { for: "ob-remote" }, "Repositorio"),
    h("input", { id: "ob-remote", type: "text", value: O.remote, oninput: (e) => { O.remote = e.target.value; } }),
    h("label", { for: "ob-dest" }, "Clonar en"),
    h("input", { id: "ob-dest", type: "text", value: O.dest, oninput: (e) => { O.dest = e.target.value; } }),
    h("ul", { class: "reqs" },
      check("git", reqs.git),
      check("PowerShell 7 (pwsh)", reqs.pwsh),
      O.platform === "win32" ? check("winget (oh-my-posh)", reqs.winget) : null,
      O.platform === "win32" ? check("Modo de desarrollador de Windows (enlaces simbólicos)", reqs.devmode) : null),
    btn("Clonar y continuar", A.clone, { variant: O.mode === "clone" ? "primary" : "", busy: O.busy && O.mode === "clone", disabled: reqs.git && !reqs.git.ok }));
  return frame(
    h("h1", null, "Conecta este equipo con tus dotfiles"),
    h("p", { class: "muted" }, "Elige un clon existente o clona el repositorio para tener tus skills, agentes y comandos en este equipo."),
    O.error ? notice("bad", O.error) : null,
    h("div", { class: "choices", onfocusin: (e) => { const m = e.target.closest(".choice") === clone ? "clone" : "existing"; if (m !== O.mode) { O.mode = m; existing.classList.toggle("on", m === "existing"); clone.classList.toggle("on", m === "clone"); } } }, existing, clone));
}
