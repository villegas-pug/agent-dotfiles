//! Mapa de zonas clicables, reconstruido en cada frame. La última zona registrada gana (modales encima).

use ratatui::layout::Rect;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    Agents,
    Inbox,
    Plans,
    Results,
    Activity,
    Delegate,
}

impl Tab {
    pub const ALL: [Tab; 6] = [
        Tab::Agents,
        Tab::Inbox,
        Tab::Plans,
        Tab::Results,
        Tab::Activity,
        Tab::Delegate,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Tab::Agents => "Agents",
            Tab::Inbox => "Inbox",
            Tab::Plans => "Plans",
            Tab::Results => "Results",
            Tab::Activity => "Activity",
            Tab::Delegate => "+ Delegate",
        }
    }

    pub fn parse(value: &str) -> Option<Tab> {
        Tab::ALL.into_iter().find(|t| {
            t.title()
                .trim_start_matches("+ ")
                .eq_ignore_ascii_case(value)
        })
    }

    pub fn index(self) -> usize {
        Tab::ALL.iter().position(|t| *t == self).unwrap_or(0)
    }
}

/// Acciones de botones. Un mismo identificador funciona con ratón y teclado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    OpenPane,
    Message,
    Logs,
    ViewPlan,
    Interrupt,
    SetOrchestrator,
    ClearOrchestrator,
    AskOrchestrator,
    Advance,
    Answer(u8),
    RawScreen,
    PlanApprove,
    PlanChanges,
    PlanReject,
    PlanComment,
    PlanDiff,
    PlanExport,
    PlanSend,
    Accept,
    ReadOutput,
    Share,
    AddAgent,
    RemoveAgent,
    Validate,
    Refresh,
    FilterState,
    FilterHarness,
    OpenTab,
    OpenZoomed,
    Help,
    Quit,
    ModalOk,
    ModalCancel,
}

/// Campos editables del formulario Delegate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    Name,
    Harness,
    Model,
    Effort,
    Mode,
    PlanAccess,
    Permission,
    Cwd,
    Task,
    Objective,
    Strategy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hit {
    Tab(Tab),
    Row(usize),
    Button(Act),
    Field(usize, Field),
    ModalItem(usize),
    /// Zona sin acción que bloquea clics a lo que hay debajo (modales).
    Block,
}

#[derive(Debug, Default)]
pub struct HitMap(Vec<(Rect, Hit)>);

impl HitMap {
    pub fn clear(&mut self) {
        self.0.clear();
    }

    pub fn push(&mut self, rect: Rect, hit: Hit) {
        if rect.width > 0 && rect.height > 0 {
            self.0.push((rect, hit));
        }
    }

    pub fn at(&self, x: u16, y: u16) -> Option<Hit> {
        self.0
            .iter()
            .rev()
            .find(|(r, _)| x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
            .map(|(_, h)| *h)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.0.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_registered_zone_wins() {
        let mut map = HitMap::default();
        map.push(Rect::new(0, 0, 10, 10), Hit::Row(1));
        map.push(Rect::new(2, 2, 3, 1), Hit::Button(Act::Quit));
        assert_eq!(map.at(3, 2), Some(Hit::Button(Act::Quit)));
        assert_eq!(map.at(9, 9), Some(Hit::Row(1)));
        assert_eq!(map.at(10, 10), None);
        map.push(Rect::new(0, 0, 0, 5), Hit::Block);
        assert_eq!(map.len(), 2, "zonas vacías se ignoran");
    }

    #[test]
    fn tabs_parse_from_cli() {
        assert_eq!(Tab::parse("inbox"), Some(Tab::Inbox));
        assert_eq!(Tab::parse("delegate"), Some(Tab::Delegate));
        assert_eq!(Tab::parse("nope"), None);
    }
}
