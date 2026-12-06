//! Bandeja de solicitudes: detecta diálogos de aprobación/pregunta en agentes `blocked` y responde con garantías.
//!
//! Reglas de seguridad:
//! - Solo se ofrecen respuestas si el reconocedor del arnés identifica exactamente el menú.
//! - Nunca se ofrecen opciones que amplían permisos ("don't ask again", auto-accept, bypass…).
//! - Antes de enviar teclas se comprueba que la solicitud sigue vigente (seq + huella del diálogo).
//! - Una solicitud se responde una sola vez (deduplicación persistente) y todo queda auditado.

use crate::activity;
use crate::contract::{Envelope, Kind};
use crate::error::{Error, Result};
use crate::herdr::{argv, HerdrApi, LiveAgent, DEFAULT_TIMEOUT};
use crate::runtime::strip_terminal;
use crate::state::{load_json, now_ms, save_json, Lock};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::Path;
use std::time::{Duration, Instant};

/// Arneses cuyo menú numerado (tecla = número de opción) está reconocido.
pub const RECOGNIZED_HARNESSES: [&str; 2] = ["claude", "codex"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RequestKind {
    Permission,
    Question,
    PlanApproval,
    Unrecognized,
}

impl RequestKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Permission => "PERMISSION",
            Self::Question => "QUESTION",
            Self::PlanApproval => "PLAN APPROVAL",
            Self::Unrecognized => "UNRECOGNIZED",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    ApproveOnce,
    Reject,
    Choice,
    Elevating,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub index: u8,
    pub label: String,
    pub key: String,
    pub role: Role,
    pub allowed: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request {
    /// `terminal_id:state_change_seq`: identifica una aparición concreta del diálogo.
    pub id: String,
    pub agent: String,
    pub harness: String,
    pub pane_id: String,
    pub terminal_id: String,
    pub workspace_id: String,
    pub seq: Option<u64>,
    pub fingerprint: String,
    pub rule: Option<String>,
    pub kind: RequestKind,
    pub question: String,
    pub detail: Vec<String>,
    pub options: Vec<Choice>,
    /// Pantalla visible saneada (siempre disponible para revisión manual).
    pub screen: String,
    pub ts: u64,
}

impl Request {
    pub fn approve_once(&self) -> Option<&Choice> {
        self.options
            .iter()
            .find(|c| c.role == Role::ApproveOnce && c.allowed)
    }
    pub fn reject(&self) -> Option<&Choice> {
        self.options
            .iter()
            .find(|c| c.role == Role::Reject && c.allowed)
    }
}

const SELECTORS: [char; 6] = ['❯', '›', '>', '▶', '●', '→'];
const ELEVATING: [&str; 14] = [
    "don't ask again",
    "do not ask again",
    "dont ask again",
    "always",
    "auto-accept",
    "auto accept",
    "bypass",
    "for this session",
    "for all",
    "allow all",
    "remember",
    "yolo",
    "skip permission",
    "dangerously",
];

/// Parsea `  ❯ 1. Yes` → (1, "Yes").
fn option_line(line: &str) -> Option<(u8, String)> {
    let mut rest = line.trim_start();
    if let Some(first) = rest.chars().next() {
        if SELECTORS.contains(&first) {
            rest = rest[first.len_utf8()..].trim_start();
        }
    }
    let digit = rest.chars().next().filter(char::is_ascii_digit)?;
    let after = &rest[1..];
    let label = after
        .strip_prefix(". ")
        .or_else(|| after.strip_prefix(") "))?
        .trim();
    if label.is_empty() {
        return None;
    }
    Some((digit.to_digit(10)? as u8, label.to_owned()))
}

/// Atajo explícito que la propia opción anuncia al final, p. ej. `Yes, proceed (y)` o `No … (esc)`.
/// Se prefiere al número porque es la tecla que el arnés documenta en pantalla.
fn shortcut(label: &str) -> Option<String> {
    let inner = label.trim_end().strip_suffix(')')?.rsplit_once('(')?.1;
    let valid =
        inner == "esc" || (inner.len() == 1 && inner.chars().all(|c| c.is_ascii_lowercase()));
    valid.then(|| inner.to_owned())
}

fn classify(label: &str, kind: RequestKind) -> (Role, bool, Option<String>) {
    let lower = label.to_lowercase();
    if ELEVATING.iter().any(|m| lower.contains(m)) {
        return (
            Role::Elevating,
            false,
            Some("Ampliaría permisos o autonomía; respóndelo en el panel si lo deseas.".into()),
        );
    }
    let starts = |words: &[&str]| words.iter().any(|w| lower.starts_with(w));
    if starts(&["yes", "allow", "approve", "proceed", "accept", "sí", "si,"]) {
        return (Role::ApproveOnce, true, None);
    }
    if starts(&["no", "reject", "deny", "cancel", "decline"]) {
        return (Role::Reject, true, None);
    }
    if kind == RequestKind::Permission {
        // En permisos, una opción ambigua no se ofrece.
        return (
            Role::Choice,
            false,
            Some("Opción ambigua en una solicitud de permiso.".into()),
        );
    }
    (Role::Choice, true, None)
}

/// Reconoce un menú numerado al final de la pantalla. Devuelve `None` si no hay coincidencia exacta.
pub fn recognize(screen: &str) -> Option<(RequestKind, String, Vec<String>, Vec<Choice>)> {
    let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
    // Último bloque de opciones consecutivas 1..n (n ≥ 2).
    let mut end = None;
    for (i, line) in lines.iter().enumerate().rev() {
        if option_line(line).is_some() {
            end = Some(i);
            break;
        }
    }
    let end = end?;
    let mut start = end;
    while start > 0 && option_line(lines[start - 1]).is_some() {
        start -= 1;
    }
    let parsed: Vec<(u8, String)> = lines[start..=end]
        .iter()
        .filter_map(|l| option_line(l))
        .collect();
    if parsed.len() < 2
        || parsed
            .iter()
            .enumerate()
            .any(|(i, (n, _))| usize::from(*n) != i + 1)
    {
        return None;
    }
    // La pregunta: línea terminada en '?' entre las 6 líneas anteriores al bloque.
    // Lo que haya entre la pregunta y las opciones (p. ej. `$ comando` en Codex) es contexto.
    let question_at = (start.saturating_sub(6)..start)
        .rev()
        .find(|&i| lines[i].trim().ends_with('?'))?;
    let question = lines[question_at].trim().to_owned();
    let between: Vec<String> = lines[question_at + 1..start]
        .iter()
        .map(|l| l.trim().to_owned())
        .filter(|l| !l.is_empty())
        .collect();
    // Contexto: líneas no vacías encima de la pregunta, hasta una regla horizontal o 12 líneas.
    let mut detail = Vec::new();
    let mut i = question_at;
    while i > 0 && detail.len() < 12 {
        i -= 1;
        let text = lines[i].trim();
        if text
            .chars()
            .filter(|c| matches!(c, '─' | '━' | '-' | '═'))
            .count()
            >= 8
            && text
                .chars()
                .all(|c| matches!(c, '─' | '━' | '-' | '═' | '╭' | '╮' | '╰' | '╯' | '│' | ' '))
        {
            break;
        }
        let text = text
            .trim_matches(|c| c == '│' || c == '╭' || c == '╰' || c == '╮' || c == '╯')
            .trim();
        if !text.is_empty() {
            detail.push(text.to_owned());
        }
    }
    detail.reverse();
    detail.extend(between);
    let q = question.to_lowercase();
    let labels = parsed
        .iter()
        .map(|(_, l)| l.to_lowercase())
        .collect::<Vec<_>>()
        .join(" | ");
    let kind = if labels.contains("keep planning") || q.contains("plan") {
        RequestKind::PlanApproval
    } else if [
        "proceed",
        "run the following",
        "allow",
        "make this edit",
        "permission",
        "execute",
        "apply",
    ]
    .iter()
    .any(|w| q.contains(w))
    {
        RequestKind::Permission
    } else {
        RequestKind::Question
    };
    let options = parsed
        .into_iter()
        .map(|(index, label)| {
            let (role, allowed, reason) = classify(&label, kind);
            Choice {
                index,
                key: shortcut(&label).unwrap_or_else(|| index.to_string()),
                label,
                role,
                allowed,
                reason,
            }
        })
        .collect();
    Some((kind, question, detail, options))
}

/// Huella del diálogo reconocido (pregunta, contexto y opciones), estable frente a cambios ajenos.
pub fn fingerprint(question: &str, detail: &[String], options: &[Choice], screen: &str) -> String {
    let material = if options.is_empty() {
        screen
            .lines()
            .map(str::trim_end)
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        format!(
            "{question}\n{}\n{}",
            detail.join("\n"),
            options
                .iter()
                .map(|o| format!("{}:{}", o.index, o.label))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    Sha256::digest(material.as_bytes())
        .iter()
        .take(12)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Construye la solicitud de un agente bloqueado (lee su pantalla visible).
pub fn inspect(
    api: &dyn HerdrApi,
    agent: &LiveAgent,
    name: &str,
    rule: Option<String>,
) -> Result<Request> {
    let screen = strip_terminal(&api.read(&agent.pane_id, "visible", 80)?);
    let recognized = RECOGNIZED_HARNESSES
        .contains(&agent.harness())
        .then(|| recognize(&screen))
        .flatten();
    let (kind, question, detail, options) =
        recognized.unwrap_or((RequestKind::Unrecognized, String::new(), vec![], vec![]));
    let fp = fingerprint(&question, &detail, &options, &screen);
    Ok(Request {
        id: format!(
            "{}:{}",
            agent.terminal_id,
            agent.state_change_seq.map_or("?".into(), |s| s.to_string())
        ),
        agent: name.into(),
        harness: agent.harness().into(),
        pane_id: agent.pane_id.clone(),
        terminal_id: agent.terminal_id.clone(),
        workspace_id: agent.workspace_id.clone(),
        seq: agent.state_change_seq,
        fingerprint: fp,
        rule,
        kind,
        question,
        detail,
        options,
        screen,
        ts: now_ms(),
    })
}

/// Regla de detección que Herdr usó para marcar el bloqueo (`agent explain --json`) [V S8].
pub fn matched_rule(api: &dyn HerdrApi, pane: &str) -> Option<String> {
    let value = api
        .call(
            &argv(&["agent", "explain", pane, "--json"]),
            DEFAULT_TIMEOUT,
        )
        .ok()?;
    value["matched_rule"]
        .as_str()
        .or_else(|| value["matched_rule"]["id"].as_str())
        .map(Into::into)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Outcome {
    pub request: String,
    pub key: String,
    pub received: bool,
    pub status_after: String,
}

fn answered_path(root: &Path) -> std::path::PathBuf {
    root.join("inbox-answered.json")
}

pub fn already_answered(root: &Path, id: &str) -> bool {
    load_json::<BTreeSet<String>>(&answered_path(root)).is_ok_and(|s| s.contains(id))
}

/// Comprueba que la solicitud sigue vigente: mismo terminal, sigue bloqueado, mismo seq y mismo diálogo.
pub fn ensure_fresh(api: &dyn HerdrApi, request: &Request) -> Result<()> {
    let current = api
        .occupant(&request.pane_id)
        .map_err(|_| Error::coded("stale", "El agente ya no está disponible."))?;
    let same_terminal = current["terminal_id"].as_str() == Some(request.terminal_id.as_str());
    let blocked = current["agent_status"] == "blocked";
    let same_seq = current["state_change_seq"].as_u64() == request.seq;
    if !(same_terminal && blocked && same_seq) {
        return Err(Error::coded(
            "stale",
            "La solicitud cambió o ya fue respondida. Actualiza la bandeja.",
        ));
    }
    let screen = strip_terminal(&api.read(&request.pane_id, "visible", 80)?);
    let recognized = recognize(&screen);
    let fp = match recognized {
        Some((_, q, d, o)) if !request.options.is_empty() => fingerprint(&q, &d, &o, &screen),
        _ => fingerprint("", &[], &[], &screen),
    };
    if fp != request.fingerprint {
        return Err(Error::coded(
            "stale",
            "El diálogo visible ya no coincide con la solicitud revisada.",
        ));
    }
    Ok(())
}

/// Responde una solicitud reconocida con la opción `index`. Garantiza vigencia, unicidad y auditoría.
pub fn answer(api: &dyn HerdrApi, root: &Path, request: &Request, index: u8) -> Result<Outcome> {
    let choice = request
        .options
        .iter()
        .find(|c| c.index == index)
        .ok_or_else(|| Error::new("La opción no existe en la solicitud."))?;
    if !choice.allowed || request.kind == RequestKind::Unrecognized {
        return Err(Error::coded(
            "not_allowed",
            choice
                .reason
                .clone()
                .unwrap_or_else(|| "Opción no permitida.".into()),
        ));
    }
    let _guard = Lock::acquire_retry(&root.join("inbox.lock"), 40)?;
    if already_answered(root, &request.id) {
        return Err(Error::coded(
            "duplicate",
            "Esta solicitud ya fue respondida.",
        ));
    }
    ensure_fresh(api, request)?;
    // Se registra antes de enviar: ante un fallo intermedio, nunca se envía dos veces.
    let mut answered: BTreeSet<String> = load_json(&answered_path(root)).unwrap_or_default();
    answered.insert(request.id.clone());
    if answered.len() > 2000 {
        let keep: Vec<String> = answered.iter().rev().take(1000).cloned().collect();
        answered = keep.into_iter().collect();
    }
    save_json(&answered_path(root), &answered)?;
    let sent = api.call(
        &argv(&["agent", "send-keys", &request.pane_id, &choice.key]),
        DEFAULT_TIMEOUT,
    );
    let (received, status_after) = match &sent {
        Ok(_) => verify_receipt(api, request, Duration::from_secs(3)),
        Err(e) => (false, format!("send_failed:{}", e.code)),
    };
    let entry = Envelope::new(
        Kind::Decision,
        "inbox_answer",
        Some(&request.agent),
        json!({"request": request.id, "kind": request.kind, "question": request.question, "detail": request.detail,
               "option": choice.label, "key": choice.key, "received": received, "status_after": status_after,
               "decided_by": "user"}),
    )
    .with_pane(Some(&request.pane_id), Some(&request.workspace_id));
    let _ = activity::record(root, &entry);
    sent?;
    Ok(Outcome {
        request: request.id.clone(),
        key: choice.key.clone(),
        received,
        status_after,
    })
}

/// Espera a que el agente salga del bloqueo o cambie de secuencia.
pub fn verify_receipt(api: &dyn HerdrApi, request: &Request, within: Duration) -> (bool, String) {
    let started = Instant::now();
    let mut last = "unknown".to_owned();
    while started.elapsed() < within {
        if let Ok(current) = api.occupant(&request.pane_id) {
            last = current["agent_status"]
                .as_str()
                .unwrap_or("unknown")
                .to_owned();
            if last != "blocked" || current["state_change_seq"].as_u64() != request.seq {
                return (true, last);
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    (false, last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::sync::Mutex;

    // Formas de diálogo derivadas de la UI de cada arnés; se reemplazarán por capturas reales en F6.
    const CLAUDE_BASH: &str = "
 Bash command

   npm audit --json
   Run npm audit

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for npm audit commands in F:\\repo
   3. No, and tell Claude what to do differently (esc)
";

    const CLAUDE_PLAN: &str = "
 Ready to code?
 Here is Claude's plan:
 ╭──────────────────────────────╮
 │ 1. Refactor module           │
 ╰──────────────────────────────╯

 Would you like to proceed?
 ❯ 1. Yes, and auto-accept edits
   2. Yes, and manually approve edits
   3. No, keep planning
";

    const CODEX_RUN: &str = "
  Would you like to run the following command?
  $ cargo test
› 1. Yes, proceed (y)
  2. Yes, and don't ask again for this command (a)
  3. No, and tell Codex what to do differently (esc)
";

    const QUESTION: &str = "
 Which database should we use?
 ❯ 1. Postgres
   2. SQLite
   3. Type something.
";

    #[test]
    fn claude_permission_offers_only_one_time_approval() {
        let (kind, question, detail, options) = recognize(CLAUDE_BASH).unwrap();
        assert_eq!(kind, RequestKind::Permission);
        assert_eq!(question, "Do you want to proceed?");
        assert!(detail.iter().any(|d| d == "npm audit --json"));
        assert_eq!(options[0].role, Role::ApproveOnce);
        assert!(options[0].allowed);
        assert_eq!(options[1].role, Role::Elevating);
        assert!(!options[1].allowed, "nunca se ofrece 'don't ask again'");
        assert_eq!(options[2].role, Role::Reject);
    }

    #[test]
    fn plan_approval_never_auto_accepts_edits() {
        let (kind, _, _, options) = recognize(CLAUDE_PLAN).unwrap();
        assert_eq!(kind, RequestKind::PlanApproval);
        assert!(!options[0].allowed, "auto-accept eleva autonomía");
        assert_eq!(options[1].role, Role::ApproveOnce);
        assert!(options[1].allowed);
        assert_eq!(options[2].role, Role::Reject);
    }

    #[test]
    fn codex_command_and_questions_are_recognized() {
        let (kind, _, detail, options) = recognize(CODEX_RUN).unwrap();
        assert_eq!(kind, RequestKind::Permission);
        assert!(detail.iter().any(|d| d.contains("cargo test")));
        assert_eq!(options.iter().filter(|o| o.allowed).count(), 2);
        assert_eq!(options[0].key, "y", "se usa el atajo anunciado en pantalla");
        assert_eq!(options[2].key, "esc");
        let (_, _, _, claude) = recognize(CLAUDE_BASH).unwrap();
        assert_eq!(claude[0].key, "1", "sin atajo, el número de la opción");
        let (kind, _, _, options) = recognize(QUESTION).unwrap();
        assert_eq!(kind, RequestKind::Question);
        assert!(options.iter().all(|o| o.allowed));
    }

    #[test]
    fn ambiguous_screens_are_not_recognized() {
        assert!(
            recognize("Working on it...\n1. first step\n2. second step\n").is_none(),
            "lista sin pregunta"
        );
        assert!(
            recognize("Proceed?\n 1. Yes\n 3. No\n").is_none(),
            "numeración no consecutiva"
        );
        assert!(
            recognize("Continue?\n 1. Yes\n").is_none(),
            "una sola opción"
        );
        assert!(recognize("").is_none());
    }

    struct FakeAgent {
        status: Mutex<String>,
        seq: Mutex<u64>,
        screen: String,
        sent: Mutex<Vec<String>>,
    }

    impl HerdrApi for FakeAgent {
        fn call(&self, args: &[String], _: Duration) -> Result<Value> {
            if args[..2] == ["agent".to_owned(), "send-keys".to_owned()] {
                self.sent.lock().unwrap().push(args[3].clone());
                *self.status.lock().unwrap() = "working".into();
                *self.seq.lock().unwrap() += 1;
                return Ok(json!({}));
            }
            Err(Error::new("inesperado"))
        }
        fn read(&self, _: &str, _: &str, _: u32) -> Result<String> {
            Ok(self.screen.clone())
        }
        fn occupant(&self, _: &str) -> Result<Value> {
            Ok(
                json!({"terminal_id": "t1", "agent_status": *self.status.lock().unwrap(), "state_change_seq": *self.seq.lock().unwrap()}),
            )
        }
    }

    fn fake() -> FakeAgent {
        FakeAgent {
            status: Mutex::new("blocked".into()),
            seq: Mutex::new(7),
            screen: CLAUDE_BASH.into(),
            sent: Mutex::default(),
        }
    }

    fn live() -> LiveAgent {
        LiveAgent {
            agent: Some("claude".into()),
            pane_id: "w1:p2".into(),
            terminal_id: "t1".into(),
            state_change_seq: Some(7),
            agent_status: Some("blocked".into()),
            ..LiveAgent::default()
        }
    }

    fn root() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("acc-inbox-{}", crate::state::unique_id(8)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn answer_is_fresh_unique_and_audited() {
        let api = fake();
        let root = root();
        let request = inspect(
            &api,
            &live(),
            "security-review",
            Some("bash_permission_prompt".into()),
        )
        .unwrap();
        assert_eq!(request.approve_once().unwrap().key, "1");
        assert_eq!(
            answer(&api, &root, &request, 2).unwrap_err().code,
            "not_allowed"
        );
        let outcome = answer(&api, &root, &request, 1).unwrap();
        assert!(outcome.received);
        assert_eq!(api.sent.lock().unwrap().as_slice(), ["1"]);
        // Segundo intento: duplicado (aunque la pantalla siguiera igual).
        assert_eq!(
            answer(&api, &root, &request, 1).unwrap_err().code,
            "duplicate"
        );
        assert_eq!(api.sent.lock().unwrap().len(), 1);
        let log = activity::tail(&root, 10);
        assert_eq!(log.last().unwrap().event, "inbox_answer");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn stale_requests_are_refused() {
        let api = fake();
        let root = root();
        let request = inspect(&api, &live(), "qa", None).unwrap();
        *api.seq.lock().unwrap() = 8; // el diálogo cambió después de revisarlo
        assert_eq!(answer(&api, &root, &request, 1).unwrap_err().code, "stale");
        assert!(api.sent.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn unrecognized_harness_gets_no_buttons() {
        let api = fake();
        let mut agent = live();
        agent.agent = Some("opencode".into());
        let request = inspect(&api, &agent, "oc", None).unwrap();
        assert_eq!(request.kind, RequestKind::Unrecognized);
        assert!(request.options.is_empty());
        assert!(
            request.screen.contains("Do you want to proceed?"),
            "el texto original siempre se muestra"
        );
    }
}
