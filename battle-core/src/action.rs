//! The combat action is selected once, before publishing snapshots or events.
//! Resource spending and later form changes cannot change the chosen variant.
use crate::{Actor, Id, Team};
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct ActionOrigin {
    pub spell: bool,
    pub owner: Id,
    pub kind: &'static str,
    pub team: Team,
    pub form: bool,
    pub action: &'static str,
}

impl ActionOrigin {
    /// Resolve an action-relative phase even when the sound bank has no matching clip.
    pub fn phase_name(self, phase: &'static str) -> std::borrow::Cow<'static, str> {
        match phase.strip_prefix('@') {
            Some(suffix) => format!("{}:{suffix}", self.action).into(),
            None => phase.into(),
        }
    }
}
impl Actor {
    pub(crate) fn base_kind(&self) -> &'static str {
        self.card_state.forms.base_key.unwrap_or(self.def.key)
    }

    pub(crate) fn action_origin(&self) -> ActionOrigin {
        ActionOrigin {
            spell: false,
            owner: self.id,
            kind: self.base_kind(),
            team: self.team,
            form: self.card_state.forms.changed,
            action: self.card_state.cast.action,
        }
    }
    pub(crate) fn select_cast_action(
        &self,
        skill: &'static Value,
        full: bool,
        stacks: usize,
    ) -> &'static str {
        if self.def.key == "gnar"
            && self
                .card_state
                .forms
                .transition
                .is_some_and(|f| f.active_cast && f.start == self.card_state.cast.start)
        {
            return "transform_active";
        }
        variant(
            &skill["cast_action"],
            self.card_state.cast.uses,
            full,
            stacks,
        )
    }
}

// Count uses from one. Resources are captured before consumption and count from zero.
fn variant(data: &Value, uses: u32, full: bool, stacks: usize) -> &str {
    if let Some(actions) = data["by_resource"].as_array() {
        if let Some(name) = actions
            .get(stacks.min(actions.len().saturating_sub(1)))
            .and_then(Value::as_str)
        {
            return name;
        }
    }
    if let Some(actions) = data["by_use"].as_array().filter(|a| !a.is_empty()) {
        return actions[uses.saturating_sub(1) as usize % actions.len()]
            .as_str()
            .unwrap_or("");
    }
    if full {
        if let Some(name) = data["full"].as_str() {
            return name;
        }
    }
    data["base"].as_str().unwrap_or("")
}

#[test]
fn action_variants_use_the_committed_inputs() {
    let rules: Value =
        serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
    let binding = |kind: &str| &rules[kind]["active_skills"][0]["cast_action"];
    let corki = binding("corki");
    assert_eq!(
        [1, 2, 3, 4].map(|n| variant(corki, n, false, 0)),
        ["active", "active", "active_big", "active"]
    );
    let gwen = binding("gwen");
    assert_eq!(
        [0, 1, 2, 3, 4].map(|n| variant(gwen, 1, n >= 3, n)),
        ["active_0", "active_1", "active_2", "active_3", "active_3"]
    );
    for (kind, base, charged) in [
        ("sett", "active", "active_strong"),
        ("pantheon", "spear_tap", "spear_tap_empowered"),
        ("aurelionsol", "active", "active_strong"),
    ] {
        let action = binding(kind);
        assert_eq!(variant(action, 1, false, 0), base);
        assert_eq!(variant(action, 1, true, 0), charged);
    }
}
