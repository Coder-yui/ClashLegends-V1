//! Read-only selection of the next swing. Chase, retarget and windup share
//! its reach, role and segment. Only starting a new windup commits its cost.
use super::AttackResource;
use crate::{
    targeting::{gap, Body},
    Action, Actor, AttackTiming, TICKS_PER_SECOND,
};

const SCALE: u64 = crate::status::NORMAL as u64;

const RAGE_CRIT_SEGMENT: u32 = 2;

pub(crate) struct SwingPlan {
    pub cycle: u32,
    pub structure: bool,
    pub first: bool,
    pub empowered: bool,
    pub resource: AttackResource,
    pub segment: u32,
    pub close: bool,
    pub role: Option<&'static str>,
    pub interval: u64,
    pub windup: u64,
    pub lock_direction: bool,
    pub hyper_charge: Option<bool>,
}

fn attack_segment(
    a: &Actor,
    s: &serde_json::Value,
    cycle: u32,
    close: bool,
    resource: AttackResource,
) -> u32 {
    if let Some((left, count)) = a.card_state.attacks.empowered.and_then(|(spec, left)| {
        spec["attack_count"]
            .as_u64()
            .map(|count| (left, count as u32))
    }) {
        count.saturating_sub(u32::from(left))
    } else if s.get("close_attack_range").is_some() {
        (cycle - 1) % 2 + if close { 2 } else { 0 }
    } else {
        match resource {
            AttackResource::Standard => cycle - 1,
            AttackResource::BuildingRage => (cycle - 1) % 2,
            AttackResource::FullRage => RAGE_CRIT_SEGMENT,
        }
    }
}

impl Actor {
    /// Planning must be side-effect free. Movement queries the same next
    /// windup when testing a card's explicit recovery-cancellation window.
    pub(crate) fn swing_plan(
        &self,
        target: Body,
        tick: u64,
        classic_nodes: bool,
    ) -> Option<SwingPlan> {
        let (windup, interval) = match self.def.action {
            Action::Strike {
                windup, interval, ..
            }
            | Action::Shot {
                windup, interval, ..
            } => (windup, interval),
            _ => return None,
        };
        let s = self.def.rules.unwrap_or(&serde_json::Value::Null);
        let structure = target.role.structure();
        let cycle = self.next_swing(structure);
        let hz = TICKS_PER_SECOND as f64;
        let seconds = super::attack::per_hit(s, "attack_pattern", cycle, f64::from(interval) / hz);
        let interval = crate::time::ceil_ticks(seconds).max(1);
        let close = s["close_attack_range"]
            .as_f64()
            .is_some_and(|r| gap(self, target) <= r);
        let resource = AttackResource::plan(self, s);
        let segment = attack_segment(self, s, cycle, close, resource);
        let node = if classic_nodes || self.def.rules.is_some() {
            crate::attack_nodes::select(self, tick, segment, structure, cycle == 1)
        } else {
            None
        };
        // Only generic actions and the sacrifice jump have no attack slot.
        let windup = node.map_or(u64::from(windup) * SCALE, |(_, n)| n.windup(interval));
        Some(SwingPlan {
            cycle,
            resource,
            segment,
            structure,
            first: (s.get("first_strike_damage_multiplier").is_some()
                && !self.card_state.attacks.first_targets.contains(&target.id))
                || (cycle == 1
                    && (s.get("form_first_attack_damage").is_some()
                        || s.get("form_first_attack_health_ratio").is_some())),
            empowered: self.card_state.attacks.empowered.is_some(),
            close,
            role: node.map(|(role, _)| role),
            interval: u64::from(interval) * SCALE,
            windup,
            lock_direction: s.get("fixed_attack_length").is_some(),
            hyper_charge: self.burst_attack(tick),
        })
    }

    // Only the burst itself changes this weapon's attack clip. Other buffs
    // (such as an external shield) do not enable the alternate role.
    pub(crate) fn burst_attack(&self, tick: u64) -> Option<bool> {
        (self.def.key == "jayce").then(|| self.hyper_charge_until(tick).is_some())
    }

    pub(crate) fn repeat_cost(&self, swing: AttackTiming) -> u64 {
        if !swing.close {
            return swing.interval_units;
        }
        let rate = self
            .def
            .rules
            .and_then(|s| s["close_attack_speed_multiplier"].as_f64())
            .unwrap_or(1.);
        (swing.interval_units as f64 / rate).round() as u64
    }

    /// Attack range measures the gap between bodies. A self-centered empowered
    /// swipe reaches from the attacker's center to the victim's nearest edge.
    pub(crate) fn attack_range(&self) -> f64 {
        let radius = self
            .card_state
            .attacks
            .empowered
            .filter(|_| {
                self.def
                    .rules
                    .is_some_and(|s| s["splash_on_release"] == true)
            })
            .and_then(|(skill, _)| skill["radius"].as_f64());
        radius.map_or(self.def.range, |r| (r - self.def.radius).max(0.))
    }

    /// Keep the next passive slot ready, cycling through normal swings on buildings.
    pub(crate) fn next_swing(&self, structure: bool) -> u32 {
        let cycle = self.card_state.attacks.swing + 1;
        let Some(pattern) = self
            .def
            .rules
            .and_then(|s| s["attack_passive_multipliers"].as_array())
        else {
            return cycle;
        };
        let count = pattern.len() as u32;
        if !structure
            || count < 2
            || pattern[((cycle - 1) % count) as usize]
                .as_f64()
                .unwrap_or(0.)
                <= 0.
        {
            return cycle;
        }
        1 + (cycle % count + self.card_state.attacks.held_passive_swings % (count - 1)) % count
    }
}
