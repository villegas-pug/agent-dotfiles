// Modelo de equivalencias entre harness (fuente: opencode/skills/sync-agents/SKILL.md). Módulo puro.
import { worst, needsAttention } from "./util.js";
import { linkSeverity, LINK_LABEL } from "./links.js";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Un comando es envoltorio si menciona «skill» y el nombre de una skill existente. */
export function wrapperOf(body, skillNames) {
  if (!/skill/i.test(body)) return null;
  const hits = skillNames.filter((s) => new RegExp(`(^|[^a-z0-9-])${escapeRe(s)}([^a-z0-9-]|$)`, "i").test(body));
  return hits.sort((x, y) => y.length - x.length)[0] || null;
}

const SKILL_TEXT = {
  equal: ["ok", "igual"],
  different: ["warn", "distinto"],
  intentional: ["info", "divergencia intencional"],
  "only-oc": ["warn", "falta en Codex"],
  "only-cx": ["warn", "falta en OpenCode"],
};

export function buildModel({ scan, doctor, git, cfg = {}, externals = [] }) {
  const { oc, cx, ocCmd, clCmd, ocAg, cxAg, clAg } = scan;
  const intentional = new Set(cfg.intentionalDivergences || []);
  const bySource = new Map();
  for (const r of doctor?.rows || []) {
    if (!r.source) continue;
    if (!bySource.has(r.source)) bySource.set(r.source, []);
    bySource.get(r.source).push(r);
  }

  const skillNames = [...new Set([...oc.keys(), ...cx.keys()])].sort();
  const skills = skillNames.map((name) => {
    const a = oc.get(name);
    const b = cx.get(name);
    let issue;
    if (a && b) issue = a.digest === b.digest ? "equal" : intentional.has(`skill:${name}`) ? "intentional" : "different";
    else issue = a ? "only-oc" : "only-cx";
    let link = null;
    if (a) {
      const row = (bySource.get(`opencode/skills/${name}`) || []).find((r) => r.target.includes("/.claude/skills/"));
      link = doctor ? (row ? row.state : "missing") : "unknown";
    }
    const [sev, label] = SKILL_TEXT[issue];
    const linkSev = link && link !== "unknown" ? linkSeverity(link) : "ok";
    return {
      kind: "skill", name, issue, oc: a, cx: b, link,
      description: (a || b).description || "",
      label: linkSev === "bad" && sev === "ok" ? "sin enlace en Claude Code" : label,
      severity: worst(sev, linkSev),
    };
  });

  const commands = [...new Set([...ocCmd.keys(), ...clCmd.keys()])].sort().map((name) => {
    const a = ocCmd.get(name);
    const b = clCmd.get(name);
    let issue;
    let wrapper = null;
    if (a && b) issue = a.bodyHash === b.bodyHash ? "equal" : intentional.has(`command:${name}`) ? "intentional" : "different";
    else if (a) { wrapper = wrapperOf(a.body, skillNames); issue = wrapper ? "wrapper" : "only-oc"; }
    else issue = "only-cl";
    const text = {
      equal: ["ok", "igual"], different: ["warn", "distinto"], intentional: ["info", "divergencia intencional"],
      wrapper: ["info", `envoltorio de ${wrapper}`], "only-oc": ["warn", "falta en Claude Code"], "only-cl": ["warn", "falta en OpenCode"],
    }[issue];
    return { kind: "command", name, issue, wrapper, oc: a, cl: b, description: (a || b).meta.description || "", severity: text[0], label: text[1] };
  });

  const agents = [...new Set([...ocAg.keys(), ...cxAg.keys(), ...clAg.keys()])].sort().map((name) => {
    const versions = { oc: ocAg.get(name), cx: cxAg.get(name), cl: clAg.get(name) };
    const present = Object.values(versions).filter(Boolean);
    const descs = new Set(present.map((v) => (v.meta.description || "").trim()));
    let issue;
    let severity;
    let label;
    if (present.length < 3) { issue = "partial"; severity = "warn"; label = `falta en ${3 - present.length} harness`; }
    else if (descs.size > 1) { issue = intentional.has(`agent:${name}`) ? "intentional" : "different"; severity = issue === "intentional" ? "info" : "warn"; label = "descripciones distintas"; }
    else { issue = "equal"; severity = "ok"; label = "igual"; }
    return { kind: "agent", name, issue, ...versions, description: present[0].meta.description || "", severity, label };
  });

  const dirty = new Set((git?.files || []).map((f) => f.path));
  const config = [...bySource.entries()]
    .filter(([source]) => !source.startsWith("opencode/skills/"))
    .map(([source, rows]) => {
      const sev = worst(...rows.map((r) => linkSeverity(r.state)));
      const bad = rows.find((r) => r.state !== "linked");
      return {
        kind: "config", name: source, rows, modified: dirty.has(source), issue: sev === "ok" ? "equal" : "link",
        description: rows.map((r) => r.target).join(" · "),
        severity: sev, label: sev === "ok" ? "enlazado" : LINK_LABEL[bad.state] || bad.state,
      };
    })
    .sort((x, y) => (x.name < y.name ? -1 : 1));

  const adoptable = externals.filter((e) => e.hasSkill);
  const all = [...skills, ...commands, ...agents, ...config];
  const counts = (list) => ({ total: list.length, pending: list.filter((x) => needsAttention(x.severity)).length });
  return {
    skills, commands, agents, config, externals, adoptable,
    counts: { skills: counts(skills), commands: counts(commands), agents: counts(agents), config: counts(config) },
    attention: all.filter((x) => needsAttention(x.severity)).sort((x, y) => (x.severity === "bad" ? -1 : 0) - (y.severity === "bad" ? -1 : 0)),
    unlinked: (doctor?.rows || []).filter((r) => r.state !== "linked"),
  };
}

/** Elementos que se pueden crear sin reemplazar nada (lote seguro). */
export function missingCreatable(model) {
  return [
    ...model.skills.filter((s) => s.issue === "only-oc" || s.issue === "only-cx"),
    ...model.commands.filter((c) => c.issue === "only-oc" || c.issue === "only-cl"),
  ];
}
