//! Offline-calibrated release points. No model assets are needed by the simulation.
use crate::Actor;
use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

type AttackRoles = BTreeMap<String, Vec<Node>>;
type Catalog = BTreeMap<String, Variants>;

#[derive(Deserialize)]
struct Variants {
    base: AttackRoles,
    alternate: Option<AttackRoles>,
}

#[derive(Deserialize)]
pub(crate) struct Node(u32);

impl Node {
    pub fn windup(&self, interval: u32) -> u64 {
        // Attack clock units are 1/1000 of a base tick. Round only here;
        // rounding a windup to whole ticks first compounds error at low speed.
        (u64::from(interval) * u64::from(self.0) + 500) / 1000
    }
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../content/attack_timing.json")).unwrap()
});

// Action exposes a whole-tick default for generic consumers. The actual
// attack clock uses the selected role and its unrounded fixed-point cost.
pub(crate) fn basic_ticks(key: &str, alternate: bool, interval: u32) -> u32 {
    let variants = &CATALOG[key];
    let roles = variants.roles(alternate);
    roles["attack"][0].windup(interval).div_ceil(1000) as u32
}

impl Variants {
    fn roles(&self, alternate: bool) -> &AttackRoles {
        if alternate {
            self.alternate.as_ref().unwrap_or(&self.base)
        } else {
            &self.base
        }
    }
}

pub(crate) fn select(
    a: &Actor,
    tick: u64,
    segment: u32,
    structure: bool,
    first_cycle: bool,
) -> Option<(&'static str, &'static Node)> {
    let roles = CATALOG.get(a.def.key)?.roles(a.card_state.forms.changed);
    // Hyper Charge speeds up the stance opener without replacing its attack.
    // An unrelated shield must not select a burst shot.
    let buff_attack = if a.def.key == "jayce" {
        a.hyper_charge_until(tick).is_some()
    } else {
        a.active_skill_buff(tick)
    };
    for (role, applies) in [
        ("empowered_attack", a.card_state.attacks.empowered.is_some()),
        ("first_strike_attack", first_cycle),
        ("active_buff_attack", buff_attack),
        ("control_immune_attack", a.card_state.status.immunity > tick),
        ("attack_structure", structure),
        ("attack", true),
    ] {
        if let Some(nodes) = roles.get(role).filter(|_| applies) {
            return Some((role, &nodes[segment as usize % nodes.len()]));
        }
    }
    None
}
