//! Estado de la TUI y traducción de teclado/ratón a intenciones (`Job`).
//! No ejecuta efectos: los trabajos quedan en `jobs` para el bucle principal.

use super::data::Snapshot;
use super::delegate::{DelegateForm, Review};
use super::hit::{Act, Field, Hit, HitMap, Tab};
use super::jobs::{Job, Outcome};
use hoc::inbox::{Request, RequestKind, Role};
use hoc::plans::PlanStatus;
use hoc::registry::{AgentView, OrchestratorChoice, Provenance};
use ratatui::crossterm::event::{
    KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};
use serde_json::json;
use std::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum StateFilter {
    #[default]
    All,
    Active,
    Attention,
    Registered,
}

impl StateFilter {
    pub fn label(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Active => "active",
            Self::Attention => "attention",
            Self::Registered => "registered",
        }
    }
    fn next(self) -> Self {
        match self {
            Self::All => Self::Active,
            Self::Active => Self::Attention,
            Self::Attention => Self::Registered,
            Self::Registered => Self::All,
        }
    }
}

/// Qué hacer con el texto de un `Input`.
#[derive(Debug, Clone, PartialEq)]
pub enum Purpose {
    Message {
        pane: String,
        agent: String,
    },
    AskOrchestrator {
        subject: String,
        about: String,
        context: serde_json::Value,
    },
    PlanComment {
        key: String,
        status: PlanStatus,
    },
    Accept {
        run: String,
        agent: String,
    },
    Field(usize, Field),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Modal {
    Input {
        title: String,
        hint: String,
        buffer: String,
        purpose: Purpose,
    },
    Select {
        title: String,
        options: Vec<String>,
        selected: usize,
        target: (usize, Field),
    },
    Confirm {
        title: String,
        body: Vec<String>,
        job: Option<Job>,
        bypass: Option<usize>,
    },
    Text {
        title: String,
        body: String,
        scroll: u16,
    },
    Review {
        review: Review,
        scroll: u16,
    },
    Help,
}

pub struct App {
    pub tab: Tab,
    pub snapshot: Snapshot,
    pub selection: [usize; 6],
    pub filter_state: StateFilter,
    pub filter_harness: Option<String>,
    pub modal: Option<Modal>,
    pub toast: Option<(String, bool, Instant)>,
    pub hits: HitMap,
    pub compact: bool,
    pub quit: bool,
    pub scroll: u16,
    pub busy: usize,
    pub delegate: DelegateForm,
    pub jobs: Vec<Job>,
    pub show_diff: bool,
    pub refresh: bool,
    pub caller: Option<String>,
    pub workspace: String,
}

impl App {
    pub fn new(
        tab: Tab,
        compact: bool,
        caller: Option<String>,
        cwd: &str,
        workspace: &str,
    ) -> Self {
        Self {
            tab,
            snapshot: Snapshot::default(),
            selection: [0; 6],
            filter_state: StateFilter::All,
            filter_harness: None,
            modal: None,
            toast: None,
            hits: HitMap::default(),
            compact,
            quit: false,
            scroll: 0,
            busy: 0,
            delegate: DelegateForm::new(cwd),
            jobs: Vec::new(),
            show_diff: false,
            refresh: false,
            caller,
            workspace: workspace.into(),
        }
    }

    // ----- datos derivados -----

    pub fn agents(&self) -> Vec<&AgentView> {
        self.snapshot
            .views
            .iter()
            .filter(|v| match self.filter_state {
                StateFilter::All => true,
                StateFilter::Active => v.native() == "working",
                StateFilter::Attention => {
                    v.native() == "blocked"
                        || matches!(
                            v.functional.as_deref(),
                            Some("Reviewing" | "Failed" | "Unknown")
                        )
                }
                StateFilter::Registered => v.origin == Provenance::Registered,
            })
            .filter(|v| self.filter_harness.as_ref().is_none_or(|h| &v.harness == h))
            .collect()
    }

    pub fn selected(&self) -> usize {
        self.selection[self.tab.index()]
    }

    pub fn selected_agent(&self) -> Option<&AgentView> {
        self.agents()
            .get(self.selection[Tab::Agents.index()])
            .copied()
    }

    /// Resultados de ejecuciones del plugin o la skill: (run, agente, estado, nota/resumen).
    pub fn results(&self) -> Vec<(String, String, String, String, bool)> {
        let mut out = Vec::new();
        for (summary, state) in self.snapshot.runs.iter().zip(&self.snapshot.states) {
            for spec in &state.plan.agents {
                let Some(record) = state.agents.get(&spec.name) else {
                    continue;
                };
                if matches!(
                    record.status.as_str(),
                    "Reviewing" | "Completed" | "Unknown" | "Failed"
                ) {
                    let text = record
                        .summary
                        .clone()
                        .or_else(|| record.note.clone())
                        .unwrap_or_default();
                    out.push((
                        summary.run.clone(),
                        spec.name.clone(),
                        record.status.clone(),
                        text,
                        state.owner == hoc::runtime::Owner::Plugin,
                    ));
                }
            }
        }
        out
    }

    fn list_len(&self) -> usize {
        match self.tab {
            Tab::Agents => self.agents().len(),
            Tab::Inbox => self.snapshot.requests.len(),
            Tab::Plans => self.snapshot.plans.len(),
            Tab::Results => self.results().len(),
            Tab::Activity => self.snapshot.activity.len(),
            Tab::Delegate => self.delegate.agents.len(),
        }
    }

    pub fn set_snapshot(&mut self, snapshot: Snapshot) {
        self.snapshot = snapshot;
        for tab in Tab::ALL {
            let previous = self.tab;
            self.tab = tab;
            let len = self.list_len();
            self.selection[tab.index()] = self.selection[tab.index()].min(len.saturating_sub(1));
            self.tab = previous;
        }
    }

    pub fn notify(&mut self, text: impl Into<String>, error: bool) {
        self.toast = Some((text.into(), error, Instant::now()));
    }

    pub fn finish(&mut self, outcome: Result<Outcome, hoc::Error>) {
        self.busy = self.busy.saturating_sub(1);
        match outcome {
            Ok(Outcome::Toast(text)) => self.notify(text, false),
            Ok(Outcome::Text { title, body }) => {
                self.modal = Some(Modal::Text {
                    title,
                    body,
                    scroll: u16::MAX,
                })
            }
            Ok(Outcome::Reports(reports)) => {
                self.delegate.reports = reports;
                self.delegate.discovering = false;
                self.notify("Capacidades de los arneses actualizadas.", false);
            }
            Ok(Outcome::Review(review)) => self.modal = Some(Modal::Review { review, scroll: 0 }),
            Err(e) => {
                self.delegate.discovering = false;
                self.notify(format!("{} ({})", e.message, e.code), true);
            }
        }
    }

    /// Motivo para no ofrecer la aprobación nativa de un plan: el agente se registró en Plan
    /// y aprobar desde su diálogo lo sacaría del modo de solo lectura.
    pub fn approval_withheld(&self, request: &Request) -> Option<&'static str> {
        if request.kind != RequestKind::PlanApproval {
            return None;
        }
        let registered_plan = self.snapshot.views.iter().any(|v| {
            v.live.terminal_id == request.terminal_id
                && v.origin == Provenance::Registered
                && v.mode.value.as_deref() == Some("Plan")
        });
        registered_plan.then_some("Agente registrado en Plan: aprobar aquí lo sacaría de solo lectura. Revisa el plan en Plans y delega la implementación aparte.")
    }

    /// Consume la petición de refresco inmediato.
    pub fn act_refresh_requested(&mut self) -> bool {
        std::mem::take(&mut self.refresh)
    }

    fn push(&mut self, job: Job) {
        self.busy += 1;
        self.jobs.push(job);
    }

    pub fn switch(&mut self, tab: Tab) {
        self.tab = tab;
        self.scroll = 0;
        self.show_diff = false;
        if tab == Tab::Delegate && self.delegate.reports.is_empty() && !self.delegate.discovering {
            self.delegate.discovering = true;
            self.push(Job::Discover(false));
        }
    }

    fn move_selection(&mut self, delta: isize) {
        let len = self.list_len();
        if len == 0 {
            return;
        }
        let index = self.tab.index();
        let next = (self.selection[index] as isize + delta).clamp(0, len as isize - 1) as usize;
        if next != self.selection[index] {
            self.selection[index] = next;
            self.scroll = 0;
            self.show_diff = false;
            if self.tab == Tab::Delegate {
                self.delegate.selected = next;
            }
        }
    }

    // ----- acciones -----

    pub fn act(&mut self, act: Act) {
        match act {
            Act::Quit => self.quit = true,
            Act::Help => self.modal = Some(Modal::Help),
            Act::Refresh if self.tab != Tab::Delegate => {
                self.refresh = true;
                self.notify("Actualizando…", false);
            }
            Act::FilterState => {
                self.filter_state = self.filter_state.next();
                self.selection[0] = 0;
            }
            Act::FilterHarness => {
                let mut harnesses: Vec<String> = self
                    .snapshot
                    .views
                    .iter()
                    .map(|v| v.harness.clone())
                    .collect();
                harnesses.sort();
                harnesses.dedup();
                self.filter_harness = match &self.filter_harness {
                    None => harnesses.first().cloned(),
                    Some(h) => harnesses.iter().skip_while(|x| *x != h).nth(1).cloned(),
                };
                self.selection[0] = 0;
            }
            Act::OpenTab => self.push(Job::OpenEntry("tab")),
            Act::OpenZoomed => self.push(Job::OpenEntry("zoomed")),
            Act::ModalCancel => self.modal = None,
            Act::ModalOk => self.confirm_modal(),
            _ => match self.tab {
                Tab::Agents => self.agent_act(act),
                Tab::Inbox => self.inbox_act(act),
                Tab::Plans => self.plan_act(act),
                Tab::Results => self.result_act(act),
                Tab::Delegate => self.delegate_act(act),
                Tab::Activity => {}
            },
        }
    }

    fn agent_act(&mut self, act: Act) {
        let Some(view) = self.selected_agent().cloned() else {
            return;
        };
        let pane = view.live.pane_id.clone();
        match act {
            Act::OpenPane => self.push(Job::Focus(pane)),
            Act::Logs => self.push(Job::Logs { pane, title: format!("{} · salida", view.name) }),
            Act::Message => {
                self.modal = Some(Modal::Input {
                    title: format!("Mensaje para {}", view.name),
                    hint: "Se envía con agent prompt y se verifica la recepción.".into(),
                    buffer: String::new(),
                    purpose: Purpose::Message { pane, agent: view.name },
                })
            }
            Act::Interrupt => {
                self.modal = Some(Modal::Confirm {
                    title: "Interrumpir agente".into(),
                    body: vec![format!("Se enviará Esc a {} ({pane}).", view.name), "El turno en curso puede perderse.".into()],
                    job: Some(Job::Interrupt { pane, agent: view.name }),
                    bypass: None,
                })
            }
            Act::SetOrchestrator => self.push(Job::SetOrchestrator(OrchestratorChoice {
                terminal_id: view.live.terminal_id.clone(),
                pane_id: pane,
                name: view.name.clone(),
            })),
            Act::ClearOrchestrator => self.push(Job::ClearOrchestrator),
            Act::AskOrchestrator => self.ask_orchestrator(
                "agent",
                &view.name,
                json!({"agent": view.name, "harness": view.harness, "state": view.display_state(), "task": view.task, "note": view.note}),
            ),
            Act::Advance => match &view.membership {
                Some(m) => self.push(Job::Advance(m.run.clone())),
                None => self.notify("El agente no pertenece a una ejecución registrada.", true),
            },
            Act::ViewPlan => {
                if let Some(index) = self.snapshot.plans.iter().position(|p| p.key == view.live.terminal_id) {
                    self.selection[Tab::Plans.index()] = index;
                    self.switch(Tab::Plans);
                } else {
                    self.notify("Este agente no tiene planes detectados.", true);
                }
            }
            _ => {}
        }
    }

    fn ask_orchestrator(&mut self, subject: &str, about: &str, context: serde_json::Value) {
        if self.snapshot.orchestrator.is_none() {
            return self.notify(
                "Elige primero un orquestador (Agents → Set orchestrator).",
                true,
            );
        }
        self.modal = Some(Modal::Input {
            title: format!("Consultar al orquestador sobre {about}"),
            hint: "Pregunta opcional. La decisión final sigue siendo tuya.".into(),
            buffer: String::new(),
            purpose: Purpose::AskOrchestrator {
                subject: subject.into(),
                about: about.into(),
                context,
            },
        });
    }

    fn inbox_act(&mut self, act: Act) {
        let Some(request) = self.snapshot.requests.get(self.selected()).cloned() else {
            return;
        };
        match act {
            Act::Answer(index) => {
                let Some(choice) = request
                    .options
                    .iter()
                    .find(|c| c.index == index && c.allowed)
                else {
                    return self.notify("Opción no disponible para esta solicitud.", true);
                };
                if choice.role == Role::ApproveOnce {
                    if let Some(reason) = self.approval_withheld(&request) {
                        return self.notify(reason, true);
                    }
                }
                let mut body = vec![
                    request.question.clone(),
                    format!("Respuesta: {} (tecla {})", choice.label, choice.key),
                    "Se comprobará que la solicitud sigue vigente antes de enviarla.".into(),
                ];
                if request.kind == RequestKind::PlanApproval && choice.role == Role::ApproveOnce {
                    body.push("Atención: el agente saldrá del modo Plan e implementará con aprobación manual de ediciones.".into());
                }
                self.modal = Some(Modal::Confirm {
                    title: format!("{} · {}", request.kind.label(), request.agent),
                    body,
                    job: Some(Job::Answer {
                        request: Box::new(request.clone()),
                        index,
                    }),
                    bypass: None,
                });
            }
            Act::OpenPane => self.push(Job::Focus(request.pane_id)),
            Act::RawScreen => {
                self.modal = Some(Modal::Text {
                    title: format!("{} · pantalla original", request.agent),
                    body: request.screen,
                    scroll: u16::MAX,
                });
            }
            Act::AskOrchestrator => self.ask_orchestrator(
                "request",
                &request.agent.clone(),
                json!({"kind": request.kind, "question": request.question, "detail": request.detail,
                       "options": request.options.iter().map(|o| &o.label).collect::<Vec<_>>()}),
            ),
            _ => {}
        }
    }

    fn plan_act(&mut self, act: Act) {
        let Some(doc) = self.snapshot.plans.get(self.selected()).cloned() else {
            return;
        };
        let comment = |status: PlanStatus, title: &str| Modal::Input {
            title: format!("{title} · {}", doc.agent),
            hint: "Comentario (opcional). Se registra; no cambia modo ni permisos.".into(),
            buffer: String::new(),
            purpose: Purpose::PlanComment {
                key: doc.key.clone(),
                status,
            },
        };
        match act {
            Act::PlanApprove => self.modal = Some(comment(PlanStatus::Approved, "Aprobar plan")),
            Act::PlanChanges => {
                self.modal = Some(comment(PlanStatus::ChangesRequested, "Solicitar cambios"))
            }
            Act::PlanReject => self.modal = Some(comment(PlanStatus::Rejected, "Rechazar plan")),
            Act::PlanComment => {
                self.modal = Some(comment(
                    doc.status.unwrap_or(PlanStatus::Pending),
                    "Comentar",
                ))
            }
            Act::PlanDiff => {
                if doc.versions.len() < 2 {
                    return self.notify("Solo hay una versión.", true);
                }
                self.show_diff = !self.show_diff;
                self.scroll = 0;
            }
            Act::PlanExport => self.push(Job::PlanExport(doc.key)),
            Act::PlanSend => {
                let Some(view) = self
                    .snapshot
                    .views
                    .iter()
                    .find(|v| v.live.terminal_id == doc.key)
                else {
                    return self.notify("El agente del plan ya no está activo.", true);
                };
                let comments: Vec<String> = doc
                    .comments
                    .iter()
                    .filter(|c| c.version == doc.versions.len())
                    .map(|c| c.text.clone())
                    .collect();
                let status = doc.status.map_or("ready", PlanStatus::label);
                let text = format!(
                    "Revisión del plan v{} por el usuario: {status}.\n{}",
                    doc.versions.len(),
                    comments.join("\n")
                );
                self.modal = Some(Modal::Input {
                    title: format!("Enviar revisión a {}", doc.agent),
                    hint: "Edita el texto. Aprobar no eleva permisos: el agente conserva su modo."
                        .into(),
                    buffer: text,
                    purpose: Purpose::Message {
                        pane: view.live.pane_id.clone(),
                        agent: view.name.clone(),
                    },
                });
            }
            Act::AskOrchestrator => {
                let content = doc.latest().map(|v| v.content.clone()).unwrap_or_default();
                self.ask_orchestrator(
                    "plan",
                    &doc.agent.clone(),
                    json!({"agent": doc.agent, "version": doc.versions.len(), "plan": content}),
                );
            }
            Act::OpenPane => {
                if let Some(view) = self
                    .snapshot
                    .views
                    .iter()
                    .find(|v| v.live.terminal_id == doc.key)
                {
                    self.push(Job::Focus(view.live.pane_id.clone()));
                }
            }
            _ => {}
        }
    }

    fn result_act(&mut self, act: Act) {
        let Some((run, agent, status, text, owned)) = self.results().get(self.selected()).cloned()
        else {
            return;
        };
        match act {
            Act::ReadOutput => self.push(Job::ReadOutput { run, agent }),
            Act::Accept if !owned => self.notify(
                "Ejecución de la skill: acepta desde su panel de origen.",
                true,
            ),
            Act::Accept if status != "Reviewing" && status != "Unknown" => {
                self.notify("No hay respuesta pendiente de revisión.", true)
            }
            Act::Accept => {
                self.modal = Some(Modal::Input {
                    title: format!("Aceptar resultado de {agent}"),
                    hint:
                        "Cita un fragmento nuevo (≥12 caracteres) de la respuesta como evidencia."
                            .into(),
                    buffer: String::new(),
                    purpose: Purpose::Accept { run, agent },
                })
            }
            Act::Advance if owned => self.push(Job::Advance(run)),
            Act::Advance => self.notify(
                "Ejecución de la skill: avanza desde su panel de origen.",
                true,
            ),
            Act::Share => self.ask_orchestrator(
                "result",
                &agent.clone(),
                json!({"agent": agent, "status": status, "summary": text}),
            ),
            _ => {}
        }
    }

    fn delegate_act(&mut self, act: Act) {
        match act {
            Act::AddAgent => {
                self.delegate.add();
                self.selection[Tab::Delegate.index()] = self.delegate.selected;
            }
            Act::RemoveAgent => {
                self.delegate.remove();
                self.selection[Tab::Delegate.index()] = self.delegate.selected;
            }
            Act::Refresh => {
                self.delegate.discovering = true;
                self.push(Job::Discover(true));
            }
            Act::Validate => self.push(Job::Validate(self.delegate.to_config())),
            _ => {}
        }
    }

    /// Abre el editor de un campo del formulario.
    pub fn edit_field(&mut self, index: usize, field: Field) {
        self.delegate.selected = index;
        self.selection[Tab::Delegate.index()] = index;
        let current = self.delegate.value(index, field);
        match self.delegate.options(index, field) {
            Some(options) if options.is_empty() => self.notify(
                "Sin opciones: actualiza el descubrimiento o elige el arnés.",
                true,
            ),
            Some(options) => {
                let selected = options.iter().position(|o| *o == current).unwrap_or(0);
                self.modal = Some(Modal::Select {
                    title: format!("{field:?}"),
                    options,
                    selected,
                    target: (index, field),
                });
            }
            None => {
                let hint = match field {
                    Field::Model => {
                        let hints = self
                            .delegate
                            .reports
                            .get(&self.delegate.agents[index].harness)
                            .map(|r| r.model_hints.join(", "))
                            .unwrap_or_default();
                        if hints.is_empty() {
                            "Vacío = modelo predeterminado del arnés.".into()
                        } else {
                            format!("Alias aceptados: {hints}. Vacío = predeterminado.")
                        }
                    }
                    Field::Cwd => "Ruta absoluta existente.".into(),
                    _ => String::new(),
                };
                self.modal = Some(Modal::Input {
                    title: format!("{field:?}"),
                    hint,
                    buffer: current,
                    purpose: Purpose::Field(index, field),
                });
            }
        }
    }

    fn choose(&mut self, option: usize) {
        let Some(Modal::Select {
            options,
            target: (index, field),
            ..
        }) = self.modal.clone()
        else {
            return;
        };
        let Some(value) = options.get(option).cloned() else {
            return;
        };
        self.modal = None;
        if field == Field::Permission && value == "Bypass" {
            self.modal = Some(Modal::Confirm {
                title: "Autorizar Bypass".into(),
                body: vec![
                    "El agente operará sin aprobaciones ni sandbox del arnés.".into(),
                    "Solo es compatible con Build/Auto. ¿Autorizas explícitamente Bypass?".into(),
                ],
                job: None,
                bypass: Some(index),
            });
            return;
        }
        self.delegate.set(index, field, value);
    }

    fn confirm_modal(&mut self) {
        let Some(modal) = self.modal.take() else {
            return;
        };
        match modal {
            Modal::Input {
                buffer, purpose, ..
            } => {
                let text = buffer.trim().to_owned();
                match purpose {
                    Purpose::Message { pane, agent } if !text.is_empty() => {
                        self.push(Job::Message { pane, agent, text })
                    }
                    Purpose::Message { .. } => self.notify("Mensaje vacío.", true),
                    Purpose::AskOrchestrator {
                        subject,
                        about,
                        context,
                    } => {
                        let ask = if text.is_empty() {
                            "Analiza este contexto y propón una decisión con sus riesgos.".into()
                        } else {
                            text
                        };
                        self.push(Job::AskOrchestrator {
                            subject,
                            about,
                            context,
                            ask,
                        });
                    }
                    Purpose::PlanComment { key, status } => self.push(Job::PlanReview {
                        key,
                        status,
                        comment: Some(text).filter(|t| !t.is_empty()),
                    }),
                    Purpose::Accept { run, agent } => self.push(Job::Accept {
                        run,
                        agent,
                        evidence: text,
                    }),
                    Purpose::Field(index, field) => self.delegate.set(index, field, buffer),
                }
            }
            Modal::Select { selected, .. } => {
                self.modal = Some(modal);
                self.choose(selected);
            }
            Modal::Confirm { job: Some(job), .. } => self.push(job),
            Modal::Confirm {
                bypass: Some(index),
                ..
            } => self.delegate.confirm_bypass(index),
            Modal::Review { review, .. } => self.push(Job::Deploy {
                config: review.config,
                token: review.confirmation,
            }),
            _ => {}
        }
    }

    // ----- entrada -----

    pub fn on_key(&mut self, key: KeyEvent) {
        if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
            self.quit = true;
            return;
        }
        if self.modal.is_some() {
            return self.modal_key(key);
        }
        match key.code {
            KeyCode::Char('q') | KeyCode::Esc => self.quit = true,
            KeyCode::Char('?') => self.act(Act::Help),
            KeyCode::Char(c @ '1'..='6') => self.switch(Tab::ALL[(c as usize) - ('1' as usize)]),
            KeyCode::Tab => self.switch(Tab::ALL[(self.tab.index() + 1) % 6]),
            KeyCode::BackTab => self.switch(Tab::ALL[(self.tab.index() + 5) % 6]),
            KeyCode::Down | KeyCode::Char('j') => self.move_selection(1),
            KeyCode::Up | KeyCode::Char('k') => self.move_selection(-1),
            KeyCode::PageDown => self.scroll = self.scroll.saturating_add(10),
            KeyCode::PageUp => self.scroll = self.scroll.saturating_sub(10),
            KeyCode::Char('r') => self.act(Act::Refresh),
            KeyCode::Char('f') => self.act(Act::FilterState),
            KeyCode::Char('h') => self.act(Act::FilterHarness),
            KeyCode::Enter | KeyCode::Char('o') => match self.tab {
                Tab::Results => self.act(Act::ReadOutput),
                Tab::Delegate => self.edit_field(self.delegate.selected, Field::Task),
                _ => self.act(Act::OpenPane),
            },
            KeyCode::Char('m') => self.act(Act::Message),
            KeyCode::Char('l') => self.act(Act::Logs),
            KeyCode::Char('p') => self.act(Act::ViewPlan),
            KeyCode::Char('i') => self.act(Act::Interrupt),
            KeyCode::Char('A') => self.act(Act::AskOrchestrator),
            KeyCode::Char('v') if self.tab == Tab::Delegate => self.act(Act::Validate),
            KeyCode::Char('n') if self.tab == Tab::Delegate => self.act(Act::AddAgent),
            KeyCode::Char('a') if self.tab == Tab::Plans => self.act(Act::PlanApprove),
            KeyCode::Char('d') if self.tab == Tab::Plans => self.act(Act::PlanDiff),
            KeyCode::Char('a') if self.tab == Tab::Inbox => self.answer_role(Role::ApproveOnce),
            KeyCode::Char('x') if self.tab == Tab::Inbox => self.answer_role(Role::Reject),
            KeyCode::Char('a') if self.tab == Tab::Results => self.act(Act::Accept),
            _ => {}
        }
    }

    fn answer_role(&mut self, role: Role) {
        let index = self
            .snapshot
            .requests
            .get(self.selected())
            .and_then(|r| r.options.iter().find(|o| o.role == role && o.allowed))
            .map(|o| o.index);
        match index {
            Some(index) => self.act(Act::Answer(index)),
            None => self.notify("Sin respuesta reconocida de ese tipo.", true),
        }
    }

    fn modal_key(&mut self, key: KeyEvent) {
        let Some(modal) = self.modal.as_mut() else {
            return;
        };
        match modal {
            Modal::Input { buffer, .. } => match key.code {
                KeyCode::Esc => self.modal = None,
                KeyCode::Enter
                    if key.modifiers.contains(KeyModifiers::ALT)
                        || key.modifiers.contains(KeyModifiers::SHIFT) =>
                {
                    buffer.push('\n')
                }
                KeyCode::Enter => self.confirm_modal(),
                KeyCode::Backspace => {
                    buffer.pop();
                }
                KeyCode::Char(c) => buffer.push(c),
                _ => {}
            },
            Modal::Select {
                options, selected, ..
            } => match key.code {
                KeyCode::Esc => self.modal = None,
                KeyCode::Down | KeyCode::Char('j') => {
                    *selected = (*selected + 1).min(options.len().saturating_sub(1))
                }
                KeyCode::Up | KeyCode::Char('k') => *selected = selected.saturating_sub(1),
                KeyCode::Enter => {
                    let option = *selected;
                    self.choose(option);
                }
                _ => {}
            },
            Modal::Text { scroll, .. } | Modal::Review { scroll, .. } => match key.code {
                KeyCode::Esc | KeyCode::Char('q') => self.modal = None,
                KeyCode::Down | KeyCode::Char('j') => *scroll = scroll.saturating_add(1),
                KeyCode::Up | KeyCode::Char('k') => *scroll = scroll.saturating_sub(1).min(9_999),
                KeyCode::PageDown => *scroll = scroll.saturating_add(10),
                KeyCode::PageUp => *scroll = scroll.saturating_sub(10).min(9_999),
                KeyCode::Enter if matches!(self.modal, Some(Modal::Review { .. })) => {
                    self.confirm_modal()
                }
                _ => {}
            },
            Modal::Confirm { .. } => match key.code {
                KeyCode::Enter | KeyCode::Char('y') => self.confirm_modal(),
                KeyCode::Esc | KeyCode::Char('n') => self.modal = None,
                _ => {}
            },
            Modal::Help => self.modal = None,
        }
    }

    pub fn on_mouse(&mut self, mouse: MouseEvent) {
        match mouse.kind {
            MouseEventKind::Down(MouseButton::Left) => {
                let Some(hit) = self.hits.at(mouse.column, mouse.row) else {
                    // Clic fuera de un modal lo cierra (salvo formularios con texto).
                    if matches!(self.modal, Some(Modal::Help | Modal::Text { .. })) {
                        self.modal = None;
                    }
                    return;
                };
                self.on_hit(hit);
            }
            MouseEventKind::ScrollDown => self.scroll_by(3),
            MouseEventKind::ScrollUp => self.scroll_by(-3),
            _ => {}
        }
    }

    fn scroll_by(&mut self, delta: i16) {
        match self.modal.as_mut() {
            Some(Modal::Text { scroll, .. } | Modal::Review { scroll, .. }) => {
                *scroll = if delta > 0 {
                    scroll.saturating_add(delta as u16)
                } else {
                    scroll.saturating_sub((-delta) as u16).min(9_999)
                }
            }
            Some(Modal::Select {
                options, selected, ..
            }) => {
                *selected =
                    (*selected as i16 + delta.signum()).clamp(0, options.len() as i16 - 1) as usize;
            }
            Some(_) => {}
            None if matches!(self.tab, Tab::Plans | Tab::Activity) && delta > 0 => {
                self.scroll = self.scroll.saturating_add(delta as u16)
            }
            None if matches!(self.tab, Tab::Plans | Tab::Activity) => {
                self.scroll = self.scroll.saturating_sub((-delta) as u16)
            }
            None => self.move_selection(delta.signum() as isize),
        }
    }

    pub fn on_hit(&mut self, hit: Hit) {
        match hit {
            Hit::Tab(tab) => self.switch(tab),
            Hit::Row(index) => {
                let len = self.list_len();
                if index < len {
                    self.selection[self.tab.index()] = index;
                    self.scroll = 0;
                    self.show_diff = false;
                    if self.tab == Tab::Delegate {
                        self.delegate.selected = index;
                    }
                }
            }
            Hit::Button(act) => self.act(act),
            Hit::Field(index, field) => self.edit_field(index, field),
            Hit::ModalItem(index) => self.choose(index),
            Hit::Block => {}
        }
    }
}
